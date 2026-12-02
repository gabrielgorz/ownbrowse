// The welcome page ("how to use Ownbrowse"): pure function that builds one self-contained HTML string (no network, no external files).
// It is shown in an isolated tab; its buttons can only ask for a fixed list of actions (ACTIONS), never anything else.
const ACTIONS = ["palette-new-tab", "ask-agent", "notes", "new-terminal", "boosts", "manage-plugins", "import-data", "settings", "archived-tabs"];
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

function welcomeHtml({ tr, keys, mac, version, configDir, dataDir, logo = "", language = "en" }) {
  const k = a => showKey(keyOf(keys, a), mac);
  const kbd = a => (k(a) ? `<kbd>${esc(k(a))}</kbd>` : "");
  const btn = (action, label) => `<button type="button" data-action="${esc(action)}">${esc(label)}</button>`;
  const row = (action, label) => `<li><span>${esc(label)}</span>${kbd(action)}</li>`;
  const card = (title, body) => `<section class="card"><h2>${esc(title)}</h2>${body}</section>`;
  return `<!doctype html>
<html lang="${esc(language)}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'unsafe-inline'">
<title>${esc(tr("Welcome to Ownbrowse"))}</title>
<style>
:root { --bg: #14141a; --card: #1d1d26; --line: #2c2c3a; --fg: #ececf3; --muted: #a3a3b8; --accent: #8a8af8; --on-accent: #14141a; color-scheme: dark; }
@media (prefers-color-scheme: light) { :root { --bg: #f4f4f7; --card: #ffffff; --line: #dcdce6; --fg: #1b1b24; --muted: #5e5e70; --accent: #5a5ae6; --on-accent: #ffffff; color-scheme: light; } }
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
main { max-width: 880px; margin: 0 auto; padding: 40px 20px 64px; }
header { display: flex; gap: 16px; align-items: center; margin-bottom: 8px; }
header img { width: 56px; height: 56px; }
h1 { margin: 0; font-size: 28px; letter-spacing: -.01em; text-wrap: balance; }
.lead { color: var(--muted); max-width: 62ch; margin: 6px 0 26px; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 380px), 1fr)); gap: 14px; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 18px 20px; min-width: 0; }
h2 { margin: 0 0 10px; font-size: 16px; }
ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 7px; }
li { display: flex; justify-content: space-between; gap: 12px; align-items: baseline; }
li span { min-width: 0; }
p { margin: 0 0 10px; color: var(--muted); }
kbd { font: 12px ui-monospace, Menlo, Consolas, monospace; background: var(--bg); border: 1px solid var(--line); border-bottom-width: 2px; border-radius: 6px; padding: 1px 7px; white-space: nowrap; }
button { font: inherit; background: var(--accent); color: var(--on-accent); border: 0; border-radius: 9px; padding: 7px 13px; cursor: pointer; margin: 4px 6px 0 0; }
button:hover { filter: brightness(1.08); } button:focus-visible { outline: 2px solid var(--fg); outline-offset: 2px; }
code { font: 12.5px ui-monospace, Menlo, Consolas, monospace; background: var(--bg); border: 1px solid var(--line); border-radius: 5px; padding: 1px 6px; overflow-wrap: anywhere; }
footer { margin-top: 26px; color: var(--muted); font-size: 13px; }
</style></head><body><main>
<header>${logo ? `<img alt="" src="${esc(logo)}">` : ""}<div><h1>${esc(tr("Welcome to Ownbrowse"))}</h1></div></header>
<p class="lead">${esc(tr("A browser whose interface is made of files that belong to you. Nothing here is locked: you, or your AI, can change anything, and an update never undoes it."))}</p>
<div class="grid">
${card(tr("Get around"), `<ul>
${row("palette-new-tab", tr("Open the command bar: search, type an address, find a tab"))}
${row("palette-address", tr("Go to an address in this tab"))}
${row("pin-tab", tr("Pin a tab (it becomes a favorite)"))}
${row("split-screen", tr("Two pages side by side"))}
${row("find-in-page", tr("Find in the page"))}
${row("bookmark-page", tr("Bookmark this page (the star)"))}
${row("close-tab", tr("Close the tab"))}
</ul><p style="margin-top:12px">${esc(tr("Type \"space Name\" in the command bar to create a space: each space has its own tabs, color and logins."))}</p>${btn("palette-new-tab", tr("Open the command bar"))}`)}
${card(tr("Make it yours"), `<p>${esc(tr("Open the command bar, type what you want different and choose \"Ask the agent\". Your AI agent changes your files, shows what changed and lets you undo it."))}</p>
${btn("ask-agent", tr("Ask the agent"))}${btn("settings", tr("Settings"))}
<ul style="margin-top:12px"><li><span><code>style.css</code> ${esc(tr("colors, spacing, animations"))}</span></li><li><span><code>settings.json</code> ${esc(tr("layout, search, language, theme"))}</span></li><li><span><code>keys.json</code> ${esc(tr("your shortcuts"))}</span></li><li><span><code>logo.svg</code> <code>icon.png</code> ${esc(tr("your own logo and app icon"))}</span></li></ul>`)}
${card(tr("More tools"), `<ul>
<li><span>${esc(tr("Notes: private, only on this computer"))}</span>${btn("notes", tr("Notes"))}</li>
<li><span>${esc(tr("A real terminal in a tab, with your AI CLI"))}</span>${btn("new-terminal", tr("Terminal"))}</li>
<li><span>${esc(tr("Boosts: a style (CSS) for one site"))}</span>${btn("boosts", tr("Boosts"))}</li>
<li><span>${esc(tr("Plugins: themes, commands and panels"))}</span>${btn("manage-plugins", tr("Plugins"))}</li>
<li><span>${esc(tr("Bring bookmarks and history from another browser"))}</span>${btn("import-data", tr("Import"))}</li>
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
</div>
<footer>Ownbrowse ${esc(version || "")} · ${esc(tr("This page lives in the command bar: search for \"How to use\" to open it again."))}</footer>
</main>
<script>document.addEventListener("click", function (e) { var b = e.target.closest("[data-action]"); if (b && window.welcome) window.welcome.run(b.getAttribute("data-action")); });</script>
</body></html>`;
}
module.exports = { ACTIONS, welcomeHtml, showKey, keyOf, esc };
