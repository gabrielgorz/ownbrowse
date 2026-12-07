// The welcome page ("how to use Ownbrowse"): pure function that builds one self-contained HTML string (no network, no external files).
// It is shown in an isolated tab; its buttons can only ask for a fixed list of actions (ACTIONS), never anything else.
const ACTIONS = ["palette-new-tab", "ask-agent", "notes", "new-terminal", "boosts", "manage-plugins", "import-data", "settings", "archived-tabs"];
// The preferences the welcome page (and the gear) may change, and their allowed values: one list for the page, the gear and the main process.
const SETTINGS = { theme: ["dark", "light", "system"], language: ["auto", "en", "pt-BR"], favorites_view: ["icons", "list"], tab_layout: ["arc", "top"], agent: ["auto", "claude", "codex", "gemini", "copilot"] };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// "CommandOrControl+Shift+D" -> "⌘⇧D" on macOS, "Ctrl+Shift+D" elsewhere.
function showKey(accel, mac) {
  if (!accel) return "";
  const m = { CommandOrControl: mac ? "⌘" : "Ctrl", Command: "⌘", Control: mac ? "⌃" : "Ctrl", Ctrl: mac ? "⌃" : "Ctrl", Shift: mac ? "⇧" : "Shift", Alt: mac ? "⌥" : "Alt", Option: "⌥", Right: "→", Left: "←" };
  const parts = String(accel).split("+").map(p => m[p] ?? p);
  return mac ? parts.join("") : parts.join("+");
}
// keys: { accelerator: action } (the person's keys.json). Returns the first accelerator of an action, or "".
const keyOf = (keys, action) => Object.entries(keys || {}).find(([, a]) => a === action)?.[0] || "";

function welcomeHtml({ tr, keys, mac, version, configDir, dataDir, logo = "", language = "en", settings = {}, factory = false }) {
  const k = a => showKey(keyOf(keys, a), mac);
  const kbd = a => (k(a) ? `<kbd>${esc(k(a))}</kbd>` : "");
  const btn = (action, label, secondary = false) => `<button type="button"${secondary ? ' class="secondary"' : ""} data-action="${esc(action)}">${esc(label)}</button>`;
  const row = (action, label) => `<li><span>${esc(label)}</span>${kbd(action)}</li>`;
  const now = { theme: "dark", language: "auto", favorites_view: "icons", tab_layout: "arc", ...settings };
  const group = (key, title, options) => `<div class="opts"><b>${esc(title)}</b><div class="optrow">${options.map(([value, label]) => `<button type="button" class="opt" data-setting="${esc(key)}" data-value="${esc(value)}" aria-pressed="${now[key] === value}">${esc(label)}</button>`).join("")}</div></div>`;
  const settingsBody = `<p>${esc(tr("Pick how the browser looks and behaves. It applies right away, and you can change it any time."))}</p>
${group("theme", tr("Theme"), [["dark", tr("Dark")], ["light", tr("Light")], ["system", tr("Like the computer")]])}
${group("language", tr("Language"), [["auto", tr("Automatic")], ["en", "English"], ["pt-BR", "Português (Brasil)"]])}
${group("favorites_view", tr("Favorites in the sidebar"), [["icons", tr("Icons")], ["list", tr("List")]])}
${group("tab_layout", tr("Where the tabs are"), [["arc", tr("Sidebar")], ["top", tr("Top bar")]])}
${factory ? `<p class="factory-note" id="factory-note">${esc(tr("The factory version is on, so your own choices are paused. Picking one here turns it off."))}</p>` : ""}
<p class="saved" id="saved" aria-live="polite"></p>`;
  let chapter = 0;   // each card is a "chapter" of the scrolling story: a big sticky title on the left, the content revealing on the right
  const card = (title, body, extra = "") => { chapter++; return `<section class="chapter" id="c${chapter}" data-title="${esc(title)}"><div class="side"><span class="num">0${chapter}</span><h2>${esc(title)}</h2>${extra}</div><div class="body rv">${body}</div></section>`; };
  return `<!doctype html>
<html lang="${esc(language)}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'unsafe-inline'">
<title>${esc(tr("Welcome to Ownbrowse"))}</title>
<style>
:root { --bg: #0e0e14; --card: #1b1b26; --line: #2b2b3b; --fg: #f1f1f7; --muted: #a6a6bd; --hue: 255; --accent: hsl(var(--hue) 88% 72%); --accent2: hsl(calc(var(--hue) + 60) 90% 66%); --on-accent: #0e0e14; color-scheme: dark; }
@media (prefers-color-scheme: light) { :root { --bg: #f6f6fa; --card: #ffffff; --line: #dedeea; --fg: #17171f; --muted: #5d5d72; --accent: hsl(var(--hue) 78% 54%); --accent2: hsl(calc(var(--hue) + 60) 80% 52%); --on-accent: #ffffff; color-scheme: light; } }
* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
html, body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
#progress { position: fixed; top: 0; left: 0; height: 3px; width: 100%; transform-origin: 0 0; transform: scaleX(var(--p, 0)); background: linear-gradient(90deg, var(--accent), var(--accent2)); z-index: 10; }
.blob { position: fixed; border-radius: 50%; filter: blur(90px); opacity: .32; pointer-events: none; z-index: 0; transform: translate3d(0, calc(var(--sy, 0) * var(--k, .1) * -1px), 0); }
.blob.a { width: 46vw; height: 46vw; left: -12vw; top: -10vw; background: var(--accent); }
.blob.b { width: 40vw; height: 40vw; right: -10vw; top: 38vh; background: var(--accent2); --k: .2; }
main { position: relative; z-index: 1; }
.hero { min-height: 100vh; display: grid; place-content: center; justify-items: center; text-align: center; padding: 40px 24px; gap: 18px; }
.hero img { width: 88px; height: 88px; filter: drop-shadow(0 12px 30px color-mix(in srgb, var(--accent) 50%, transparent)); }
.hero h1 { margin: 0; font-size: clamp(40px, 9vw, 92px); line-height: 1.02; letter-spacing: -.035em; text-wrap: balance; background: linear-gradient(120deg, var(--fg) 20%, var(--accent) 60%, var(--accent2)); -webkit-background-clip: text; background-clip: text; color: transparent; }
.lead { color: var(--muted); max-width: 54ch; margin: 0; font-size: clamp(16px, 2.2vw, 21px); }
.cue { margin-top: 34px; color: var(--muted); font-size: 13px; letter-spacing: .08em; text-transform: uppercase; display: grid; justify-items: center; gap: 8px; }
.cue::after { content: ""; width: 1.5px; height: 44px; background: linear-gradient(var(--accent), transparent); animation: cue 1.8s ease-in-out infinite; transform-origin: top; }
@keyframes cue { 0% { transform: scaleY(0); } 60% { transform: scaleY(1); } 100% { transform: scaleY(1); opacity: 0; } }
.chapter { display: grid; grid-template-columns: minmax(220px, 5fr) 7fr; gap: clamp(24px, 6vw, 90px); max-width: 1080px; margin: 0 auto; padding: 14vh 28px; align-items: start; }
.side { position: sticky; top: 18vh; }
.num { font: 600 14px ui-monospace, Menlo, monospace; color: var(--accent); letter-spacing: .12em; }
h2 { margin: 6px 0 18px; font-size: clamp(30px, 5vw, 54px); line-height: 1.05; letter-spacing: -.03em; text-wrap: balance; }
.body { background: color-mix(in srgb, var(--card) 86%, transparent); border: 1px solid var(--line); border-radius: 22px; padding: 26px 28px; backdrop-filter: blur(10px); }
ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
li { display: flex; justify-content: space-between; gap: 14px; align-items: baseline; padding-bottom: 12px; border-bottom: 1px solid var(--line); }
li:last-child { border-bottom: 0; padding-bottom: 0; }
li span { min-width: 0; }
p { margin: 0 0 12px; color: var(--muted); }
kbd { font: 12px ui-monospace, Menlo, Consolas, monospace; background: var(--bg); border: 1px solid var(--line); border-bottom-width: 2px; border-radius: 7px; padding: 2px 8px; white-space: nowrap; }
button { font: inherit; font-weight: 600; background: var(--accent); color: var(--on-accent); border: 0; border-radius: 999px; padding: 9px 18px; cursor: pointer; margin: 6px 8px 0 0; transition: transform .15s, filter .15s; }
button:hover { filter: brightness(1.1); transform: translateY(-1px); } button:focus-visible { outline: 2px solid var(--fg); outline-offset: 3px; }
button.secondary { background: transparent; color: var(--fg); border: 1px solid var(--line); }
code { font: 13px ui-monospace, Menlo, Consolas, monospace; background: var(--bg); border: 1px solid var(--line); border-radius: 6px; padding: 1px 7px; overflow-wrap: anywhere; }
.mock { margin-top: 22px; border: 1px solid var(--line); border-radius: 14px; overflow: hidden; background: linear-gradient(160deg, color-mix(in srgb, var(--accent) 55%, var(--bg)), color-mix(in srgb, var(--accent2) 30%, var(--bg))); box-shadow: 0 20px 50px color-mix(in srgb, var(--accent) 25%, transparent); transform: perspective(900px) rotateY(calc(var(--p, 0) * -14deg + 7deg)) rotateX(3deg); transition: transform .2s; }
.mock-bar { display: flex; gap: 6px; padding: 10px 12px; } .mock-bar i { width: 9px; height: 9px; border-radius: 50%; background: rgba(255,255,255,.55); }
.mock-win { display: grid; grid-template-columns: 30% 1fr; gap: 10px; padding: 0 12px 12px; height: 120px; }
.mock-side, .mock-page { display: grid; align-content: start; gap: 8px; } .mock b { display: block; height: 14px; border-radius: 7px; background: rgba(255,255,255,.28); } .mock-page { background: rgba(255,255,255,.16); border-radius: 10px; padding: 10px; } .mock-page b:first-child { width: 70%; }
.opts { margin-bottom: 16px; } .opts b { display: block; margin-bottom: 8px; }
.optrow { display: flex; flex-wrap: wrap; gap: 8px; }
button.opt { background: transparent; color: var(--fg); border: 1px solid var(--line); margin: 0; font-weight: 500; }
button.opt[aria-pressed="true"] { background: var(--accent); color: var(--on-accent); border-color: transparent; font-weight: 650; }
.factory-note { padding: 8px 12px; border-radius: 10px; background: color-mix(in srgb, var(--accent) 16%, transparent); color: var(--fg); font-size: 13px; }
.saved { min-height: 1.4em; margin: 6px 0 0; font-size: 13px; }
.closing { text-align: center; padding: 16vh 24px 12vh; color: var(--muted); font-size: 14px; display: grid; gap: 14px; justify-items: center; }
.closing .big { font-size: clamp(28px, 5vw, 48px); letter-spacing: -.03em; color: var(--fg); font-weight: 650; }
#dots { position: fixed; right: 18px; top: 50%; transform: translateY(-50%); display: grid; gap: 12px; z-index: 5; }
#dots a { width: 9px; height: 9px; border-radius: 50%; background: var(--line); transition: transform .2s, background .2s; display: block; }
#dots a.on { background: var(--accent); transform: scale(1.5); }
.js .rv { opacity: 0; transform: translateY(34px); transition: opacity .7s ease, transform .7s cubic-bezier(.2,.7,.2,1); }
.js .rv.in { opacity: 1; transform: none; }
.js .rv li { opacity: 0; transform: translateY(14px); transition: opacity .5s ease, transform .5s ease; transition-delay: calc(var(--i, 0) * 70ms + 150ms); }
.js .rv.in li { opacity: 1; transform: none; }
@media (max-width: 780px) { .chapter { grid-template-columns: 1fr; padding: 9vh 20px; } .side { position: static; } #dots { display: none; } }
@media (prefers-reduced-motion: reduce) { html { scroll-behavior: auto; } .js .rv, .js .rv li { opacity: 1; transform: none; transition: none; } .cue::after, .blob, .mock { animation: none; transform: none; transition: none; } }
</style></head><body><div id="progress"></div><div class="blob a"></div><div class="blob b"></div><nav id="dots" aria-label="${esc(tr("Welcome"))}"></nav><main>
<header class="hero">${logo ? `<img alt="" src="${esc(logo)}">` : ""}<h1>${esc(tr("Welcome to Ownbrowse"))}</h1>
<p class="lead">${esc(tr("A browser whose interface is made of files that belong to you. Nothing here is locked: you, or your AI, can change anything, and an update never undoes it."))}</p>
<div>${btn("palette-new-tab", tr("Open the command bar"))}${btn("import-data", tr("Import from another browser…"), true)}</div><div class="cue">${esc(tr("Scroll to explore"))}</div></header>

${card(tr("Get around"), `<ul>
${row("palette-new-tab", tr("Open the command bar: search, type an address, find a tab"))}
${row("palette-address", tr("Go to an address in this tab"))}
${row("pin-tab", tr("Pin a tab (it becomes a favorite)"))}
${row("split-screen", tr("Two pages side by side"))}
${row("find-in-page", tr("Find in the page"))}
${row("bookmark-page", tr("Bookmark this page (the star)"))}
${row("close-tab", tr("Close the tab"))}
</ul><p style="margin-top:12px">${esc(tr("Type \"space Name\" in the command bar to create a space: each space has its own tabs, color and logins."))}</p>${btn("palette-new-tab", tr("Open the command bar"))}`)}
${card(tr("Choose your settings"), settingsBody)}
${card(tr("Make it yours"), `<p>${esc(tr("Open the command bar, type what you want different and choose \"Ask the agent\". Your AI agent changes your files, shows what changed and lets you undo it."))}</p>
${btn("ask-agent", tr("Ask the agent"))}${btn("settings", tr("Settings"))}
<ul style="margin-top:12px"><li><span><code>style.css</code> ${esc(tr("colors, spacing, animations"))}</span></li><li><span><code>settings.json</code> ${esc(tr("layout, search, language, theme"))}</span></li><li><span><code>keys.json</code> ${esc(tr("your shortcuts"))}</span></li><li><span><code>logo.svg</code> <code>icon.png</code> ${esc(tr("your own logo and app icon"))}</span></li></ul>`, `<div class="mock" aria-hidden="true"><div class="mock-bar"><i></i><i></i><i></i></div><div class="mock-win"><div class="mock-side"><b></b><b></b><b></b><b></b></div><div class="mock-page"><b></b><b></b><b></b></div></div></div>`)}
${card(tr("More tools"), `<ul>
<li><span>${esc(tr("Notes: private, only on this computer"))}</span>${btn("notes", tr("Notes"))}</li>
<li><span>${esc(tr("A real terminal in a tab, with your AI CLI"))}</span>${btn("new-terminal", tr("Terminal"))}</li>
<li><span>${esc(tr("Boosts: a style (CSS) for one site"))}</span>${btn("boosts", tr("Boosts"))}</li>
<li><span>${esc(tr("Plugins: themes, commands and panels"))}</span>${btn("manage-plugins", tr("Plugins"))}</li>
<li><span>${esc(tr("Tabs that sat idle are archived, never deleted"))}</span>${btn("archived-tabs", tr("Archive"))}</li>
</ul>`)}
${card(tr("Safe by design"), `<ul>
<li><span>${esc(tr("Sites run in a sandbox, with no access to your files."))}</span></li>
<li><span>${esc(tr("The interface has no network at all."))}</span></li>
<li><span>${esc(tr("An update never touches what you changed or created."))}</span></li>
<li><span>${esc(tr("The agent never installs a plugin nor opens a terminal: that is always your action."))}</span></li>
<li><span>${esc(tr("In Settings you can turn on \"Require my approval\" to review everything first."))}</span></li>
</ul>`)}
${card(tr("Where your files are"), `<p>${esc(tr("Your configuration (edit freely, it applies live):"))}</p><p><code>${esc(configDir)}</code></p><p>${esc(tr("Your data (history, bookmarks, notes):"))}</p><p><code>${esc(dataDir)}</code></p><p>${esc(tr("Emergency exit if you break something:"))} <kbd>${esc(showKey("Control+Alt+Shift+Escape", mac))}</kbd></p>`)}
<footer class="closing"><div class="big">Ownbrowse</div><div>${esc(version || "")} · ${esc(tr("This page lives in the command bar: search for \"How to use\" to open it again."))}</div></footer>
</main>
<script>
document.documentElement.classList.add("js");
document.addEventListener("click", function (e) {
  var b = e.target.closest("[data-action]"); if (b && window.welcome) { window.welcome.run(b.getAttribute("data-action")); return; }
  var o = e.target.closest("[data-setting]"); if (!o || !window.welcome) return;
  window.welcome.set(o.getAttribute("data-setting"), o.getAttribute("data-value")).then(function (r) {
    var s = document.getElementById("saved");
    if (r && r.ok) { var fnote = document.getElementById("factory-note"); if (fnote) fnote.remove(); [].forEach.call(o.parentNode.children, function (x) { x.setAttribute("aria-pressed", String(x === o)); }); s.textContent = "✓"; setTimeout(function () { s.textContent = ""; }, 1500); }
    else s.textContent = (r && r.error) || "×";
  });
});
(function () {
  var root = document.documentElement, still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.querySelectorAll(".rv li").forEach(function (li, n) { li.style.setProperty("--i", n % 8); });
  var io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }); }, { threshold: .15 });
  document.querySelectorAll(".rv").forEach(function (n) { io.observe(n); });
  var dots = document.getElementById("dots"), chapters = [].slice.call(document.querySelectorAll(".chapter"));
  chapters.forEach(function (c) { var a = document.createElement("a"); a.href = "#" + c.id; a.title = c.getAttribute("data-title"); dots.appendChild(a); });
  var co = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) [].forEach.call(dots.children, function (a) { a.classList.toggle("on", a.getAttribute("href") === "#" + e.target.id); }); }); }, { rootMargin: "-45% 0px -45% 0px" });
  chapters.forEach(function (c) { co.observe(c); });
  var tick = false;
  function frame() { tick = false; var max = Math.max(1, root.scrollHeight - innerHeight), p = Math.min(1, scrollY / max); root.style.setProperty("--p", p.toFixed(4)); root.style.setProperty("--sy", String(Math.round(scrollY))); if (!still) root.style.setProperty("--hue", String(Math.round(255 + p * 110))); }
  addEventListener("scroll", function () { if (!tick) { tick = true; requestAnimationFrame(frame); } }, { passive: true }); frame();
})();
</script>
</body></html>`;
}
module.exports = { ACTIONS, SETTINGS, welcomeHtml, showKey, keyOf, esc };
