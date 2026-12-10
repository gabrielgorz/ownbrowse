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
  const T = { more: tr("More actions"), openHere: tr("Open in the current tab"), del: tr("Delete"), sure: tr("Click again to confirm"), empty: tr("Nothing here yet."), noMatch: tr("Nothing found."),
    newFolder: tr("New folder"), folderName: tr("Folder name"), rename: tr("Rename"), moveTo: tr("Move to…"), top: tr("(top level)"),
    delDay: tr("Delete this day"), clearAll: tr("Clear all history"), showFolder: tr("Show in folder"), remove: tr("Remove from the list"), clearList: tr("Clear the list"), failed: tr("Failed"), cancelled: tr("Cancelled"),
    downloading: tr("Downloading"), done: tr("Done"), noOpen: tr("For safety, programs and scripts are not opened from here. Show it in the folder instead."), deleteFolderNote: tr("This also deletes every bookmark and subfolder inside.") };
  return `<!doctype html>
<html lang="${esc(language)}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'unsafe-inline'">
<title>${esc(tr(TITLES[page]))}</title>
<style>
:root { --bg: #0e0e14; --card: #1b1b26; --line: #2b2b3b; --fg: #f1f1f7; --muted: #a6a6bd; --hue: 255; --accent: hsl(var(--hue) 88% 72%); --on-accent: #0e0e14; --danger: #ff7a8a; color-scheme: dark; }
@media (prefers-color-scheme: light) { :root { --bg: #f6f6fa; --card: #ffffff; --line: #dedeea; --fg: #17171f; --muted: #5d5d72; --accent: hsl(var(--hue) 78% 54%); --on-accent: #ffffff; --danger: #c4243a; color-scheme: light; } }
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
main { max-width: 850px; margin: 0 auto; padding: 28px clamp(12px, 4vw, 28px) 60px; }
header { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; margin-bottom: 20px; }
h1 { margin: 0 auto 0 0; font-size: clamp(26px, 5vw, 38px); letter-spacing: -.03em; }
h2 { margin: 0 auto 0 0; font-size: 14px; color: var(--muted); font-weight: 600; }
input, select, button { font: inherit; color: var(--fg); max-width: 100%; min-width: 0; }
input, select { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 7px 10px; }
input[type=search] { flex: 1 0 100%; width: 100%; }
button { font-size: 13px; font-weight: 600; background: transparent; border: 1px solid var(--line); border-radius: 8px; padding: 5px 10px; cursor: pointer; overflow-wrap: anywhere; }
button:hover { border-color: var(--accent); }
button.primary { background: var(--accent); color: var(--on-accent); border-color: transparent; }
button.danger.sure { color: var(--danger); border-color: var(--danger); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.list { background: var(--card); border: 1px solid var(--line); border-radius: 12px; }
.list > * + * { border-top: 1px solid var(--line); }
.row, .day, .acts, #tools { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: start; }
.row, .folder-tools { padding: 10px 12px; }
.day { padding: 10px 2px 6px; }
.row .main { flex: 1 1 180px; min-width: 0; }
.t { display: block; overflow-wrap: anywhere; font-weight: 600; }
button.t { border: 0; padding: 0; font: inherit; font-weight: 600; text-align: start; }
button.t:hover { text-decoration: underline; }
.u, .note, .more { color: var(--muted); font-size: 13px; overflow-wrap: anywhere; }
.u { display: block; }
summary { cursor: pointer; min-height: 24px; overflow-wrap: anywhere; }
.more { max-width: 100%; }
.more[open] { flex: 1 0 100%; }
.acts { padding-top: 6px; color: var(--fg); }
.acts .u { flex-basis: 100%; }
.folder > summary { display: list-item; padding: 10px 12px; font-weight: 600; }
.folder-body { margin-inline-start: 5px; border-inline-start: 1px solid var(--line); }
.empty { color: var(--muted); padding: 22px; text-align: center; }
progress { display: block; width: 120px; max-width: 100%; accent-color: var(--accent); }
.note { margin: 0; flex-basis: 100%; }
#action-error:not(:empty) { color: var(--danger); margin-bottom: 10px; }
</style></head><body><main>
<header><h1>${esc(tr(TITLES[page]))}</h1><div id="tools"></div><input type="search" id="q" maxlength="200" aria-label="${esc(tr("Search"))}" placeholder="${esc(tr("Search"))}"></header>
<p id="action-error" class="note" role="status"></p>
<div id="out"></div>
<script>
const PAGE = ${JSON.stringify(page)}, T = ${JSON.stringify(T).replace(/</g, "\\u003c")}, LANG = ${JSON.stringify(language)};
const out = document.getElementById("out"), q = document.getElementById("q"), tools = document.getElementById("tools");

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value);
  }
  for (const child of children.flat()) if (child != null) el.append(child);
  return el;
}
function btn(label, fn, cls = "", key = label) {
  return h("button", { type: "button", class: cls, "data-control": key, onclick: fn }, label);
}
let disarm;
function sure(label, fn) {
  let timeout;
  const reset = () => {
    clearTimeout(timeout);
    b.classList.remove("sure");
    b.textContent = label;
    if (disarm === reset) disarm = null;
  };
  const b = btn(label, () => {
    if (disarm === reset) { reset(); fn(); return; }
    disarm?.();
    disarm = reset;
    b.classList.add("sure");
    b.textContent = label + " · " + T.sure;
    timeout = setTimeout(reset, 3000);
  }, "danger");
  b.addEventListener("blur", reset);
  b.addEventListener("keydown", e => {
    if (e.key === "Escape") reset();
    if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault();
  });
  return b;
}
window.addEventListener("blur", () => disarm?.());
function call(verb, arg) { return window.library.call(verb, arg || {}); }
async function perform(verb, arg) {
  const status = document.getElementById("action-error");
  let response;
  try { response = await call(verb, arg); } catch {}
  status.textContent = response?.ok ? "" : T.failed;
  return response?.ok;
}
async function act(verb, arg) { if (await perform(verb, arg)) return refresh(); }
function more(label, actions) {
  const d = h("details", { class: "more" },
    h("summary", { "aria-label": T.more + " — " + label, "data-control": "more" }, T.more),
    h("div", { class: "acts" }, actions));
  d.addEventListener("toggle", () => { if (!d.open && d.querySelector(".sure")) disarm?.(); });
  return d;
}
function row(key, title, open, info, actions) {
  return h("div", { class: "row", "data-key": key },
    h("div", { class: "main" }, open ? btn(title, open, "t", "title") : h("span", { class: "t" }, title), info),
    actions.length ? more(title, actions) : null);
}
function meta(text) { return text ? h("span", { class: "u" }, text) : null; }
function empty() { return h("div", { class: "empty", role: "status" }, q.value.trim() ? T.noMatch : T.empty); }
function list(rows) { return rows.length ? h("div", { class: "list" }, rows) : empty(); }
function terms(text) { return text.toLowerCase().split(/\\s+/).filter(Boolean); }
function matches(text, query) { return query.every(t => text.toLowerCase().includes(t)); }

function webRow(entry, details, actions) {
  const { url } = entry;
  return row(url, entry.title || url, () => act("open", { url, mode: "tab" }), details,
    [meta(url), btn(T.openHere, () => act("open", { url, mode: "current" })), ...actions]);
}
const openFolders = new Set();
function drawBookmarks(d) {
  const query = terms(q.value), byParent = Object.groupBy(d.folders, f => f.parent);
  const items = Object.groupBy(d.items, m => m.folder || "");
  function picker(skip, fn) {
    const s = h("select", { "aria-label": T.moveTo, "data-control": "move" }, h("option", { value: "-" }, T.moveTo));
    // Avoid building hundreds of options for every bookmark on every refresh.
    s.addEventListener("focus", () => {
      s.append(h("option", { value: "" }, T.top));
      const excluded = new Set();
      function exclude(id) {
        excluded.add(id);
        for (const child of byParent[id] || []) exclude(child.id);
      }
      if (skip) exclude(skip);
      for (const f of d.folders) if (!excluded.has(f.id)) s.append(h("option", { value: f.id }, f.path));
    }, { once: true });
    s.addEventListener("change", () => {
      const value = s.value;
      s.value = "-";
      if (value !== "-") fn(value);
    });
    return s;
  }
  function bookmark(m) {
    return webRow(m, query.length ? meta(m.path || T.top) : null, [
      picker(null, folder => act("move", { url: m.url, folder })),
      sure(T.del, () => act("delete", { url: m.url })),
    ]);
  }
  function folderActions(f) {
    const name = h("input", { value: f.name, "aria-label": T.folderName, "data-control": "name", maxlength: 100 });
    return [
      name, btn(T.rename, () => act("folder-rename", { id: f.id, name: name.value })),
      picker(f.id, parent => act("folder-move", { id: f.id, parent })),
      h("p", { class: "note" }, T.deleteFolderNote),
      sure(T.del, () => act("folder-delete", { id: f.id })),
    ];
  }
  function walk(parent) {
    return [
      ...(byParent[parent] || []).map(f => {
        const d = h("details", { class: "folder", "data-key": f.id },
          h("summary", { class: "row", "data-control": "folder" }, f.name),
          h("div", { class: "folder-body" }, h("div", { class: "folder-tools" }, more(f.path, folderActions(f))), walk(f.id)));
        d.open = openFolders.has(f.id);
        return d;
      }),
      ...(items[parent] || []).map(bookmark),
    ];
  }
  const rows = query.length
    ? [...d.items.map(bookmark), ...d.folders.filter(f => matches(f.path, query)).map(f => row(f.id, f.path, null, null, folderActions(f)))]
    : walk("");
  out.replaceChildren(list(rows));
}
function drawHistory(d) {
  const days = new Map();
  for (const e of d.items) {
    if (!days.has(e.day)) days.set(e.day, []);
    days.get(e.day).push(e);
  }
  const rows = [];
  for (const [day, entries] of days) {
    const label = new Date(entries[0].t).toLocaleDateString(LANG, { weekday: "long", year: "numeric", month: "long", day: "numeric" });
    rows.push(h("div", { class: "day", "data-key": day }, h("h2", {}, label), more(label, [sure(T.delDay, () => act("delete-day", { day }))])),
      list(entries.map(e => webRow(e, meta(new Date(e.t).toLocaleTimeString(LANG, { hour: "2-digit", minute: "2-digit" })),
        [sure(T.del, () => act("delete", { url: e.url }))]))));
  }
  out.replaceChildren(...(rows.length ? rows : [empty()]));
}
function size(n) {
  return new Intl.NumberFormat(LANG, { style: "unit", unit: n > 1048576 ? "megabyte" : "kilobyte", maximumFractionDigits: 1 })
    .format(n > 1048576 ? n / 1048576 : Math.ceil(n / 1024));
}
function drawDownloads(d) {
  const query = terms(q.value);
  out.replaceChildren(list(d.items.filter(x => matches(x.name, query)).map(x => {
    const { id } = x, active = x.state === "downloading", done = x.state === "completed";
    const state = done ? T.done + (x.total ? " · " + size(x.total) : "") : active ? T.downloading : x.state === "cancelled" ? T.cancelled : T.failed;
    const bar = active ? h("progress", { "aria-label": T.downloading + " — " + x.name,
      ...(x.total > 0 ? { max: x.total, value: x.received } : {}) }) : null;
    const actions = [];
    if (done && !x.canOpen) actions.push(meta(T.noOpen));
    if (done) actions.push(btn(T.showFolder, () => act("show", { id })));
    if (!active) actions.push(btn(T.remove, () => act("remove", { id })));
    return row(String(id), x.name, done && x.canOpen ? () => act("open", { id }) : null,
      [meta(state + (active && x.received ? " · " + size(x.received) : "")), bar], actions);
  })));
}
const DRAW = { bookmarks: drawBookmarks, history: drawHistory, downloads: drawDownloads };
let revision = 0;
function refresh() {
  const request = ++revision;
  return call("list", { q: q.value }).then(r => {
    if (request !== revision || !r?.ok) return;
    const focused = document.activeElement, scope = focused?.closest("#out [data-key]");
    const menus = new Set([...out.querySelectorAll(".more[open]")].map(d => d.closest("[data-key]").dataset.key));
    for (const d of out.querySelectorAll(".folder")) {
      if (d.open) openFolders.add(d.dataset.key);
      else openFolders.delete(d.dataset.key);
    }
    if (out.contains(focused)) disarm?.();
    DRAW[PAGE](r.data);
    for (const d of out.querySelectorAll(".more")) d.open = menus.has(d.closest("[data-key]").dataset.key);
    if (scope) {
      const next = [...out.querySelectorAll("[data-key]")].find(e => e.dataset.key === scope.dataset.key);
      const controls = [...(next?.querySelectorAll("[data-control]") || [])].filter(e => e.closest("[data-key]") === next && e.getClientRects().length);
      const target = controls.find(e => e.dataset.control === focused.dataset.control) || controls[0] || q;
      target.focus({ preventScroll: target !== q });
    }
  });
}
if (PAGE === "bookmarks") {
  const nf = h("input", { "aria-label": T.folderName, placeholder: T.folderName, maxlength: 100, hidden: "" });
  const create = btn(T.newFolder, async () => {
    if (nf.hidden) { nf.hidden = false; nf.focus(); return; }
    if (!await perform("folder-create", { name: nf.value, parent: "" })) { nf.focus(); return; }
    nf.value = "";
    nf.hidden = true;
    create.focus();
    refresh();
  }, "primary");
  nf.addEventListener("keydown", e => { if (e.key === "Enter" && !e.isComposing && !e.repeat) create.click(); });
  tools.append(create, nf);
}
if (PAGE === "history") tools.append(sure(T.clearAll, () => act("clear")));
if (PAGE === "downloads") tools.append(sure(T.clearList, () => act("clear")));
q.addEventListener("input", refresh);
window.library.onChange(refresh);
refresh();
</script></main></body></html>`;
}
module.exports = { VERBS, PAGES, TITLES, libraryHtml };
