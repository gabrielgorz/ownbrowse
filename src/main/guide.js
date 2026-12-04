// Generates the agent guide (AGENTS.md) and the JSON Schemas from what the CODE accepts: actions, fields, CSS variables and selectors.
// The app rewrites these files at every start, so the guide is never out of date with the program. Pure function: tested with `npm test`.
const { EMERGENCY_KEY } = require("./url.js");
const { PERMISSIONS: PLUGIN_PERMS, API_PLUGIN } = require("./plugins.js");

// Reads the :root variables from base.css (with the default value) and the #id/.class selectors.
function readCss(css) {
  const root = (css.match(/:root\s*\{([^}]*)\}/) || [])[1] || "";
  const variables = [...root.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(m => ({ name: m[1], defaultValue: m[2].trim().replace(/\s*\/\*.*$/, "") }));
  const selectors = new Set();
  for (const rule of css.replace(/\/\*[\s\S]*?\*\//g, "").split("}")) {
    const selected = rule.split("{")[0];
    if (!rule.includes("{") || /^\s*(:root|@|\*|html|body$)/.test(selected)) continue;
    for (const m of selected.matchAll(/[#.][a-zA-Z][\w-]*/g)) selectors.add(m[0]);
  }
  return { variables, selectors: [...selectors].sort() };
}

function settingsSchema(fields) {
  const props = {};
  for (const [k, c] of Object.entries(fields)) {
    props[k] = { type: c.kind, description: c.desc, default: c.defaultValue, ...(c.values ? { enum: c.values } : {}), ...(c.kind === "array" ? { maxItems: 8, items: { type: "object", required: ["title", "url"], properties: { title: { type: "string", maxLength: 40 }, url: { type: "string", description: "http(s) address" } } } } : {}), ...(c.min !== undefined ? { minimum: c.min, maximum: c.max } : {}) };
  }
  return { $schema: "http://json-schema.org/draft-07/schema#", title: "settings.json for the browser", type: "object", properties: props, required: ["tab_layout", "search", "home"], additionalProperties: true };
}
function keysSchema(actions) {
  return { $schema: "http://json-schema.org/draft-07/schema#", title: "keys.json for the browser", type: "object", additionalProperties: { type: "string", enum: Object.keys(actions) },
    description: "key (Electron format, e.g. CommandOrControl+T) -> action" };
}

function generateGuide({ home, actions, fields, css, version, missingShortcuts = [], hasInterface = false, interfaceApi = 1, installedPlugins = [] }) {
  const permLines = Object.entries(PLUGIN_PERMS).map(([k, p]) => `| \`${k}\` | **${p.level}** | ${p.text} |`).join("\n");
  const installRequest = installedPlugins.length ? installedPlugins.map(p => `- \`${p.id}\` ${p.version}: ${p.status === "ok" ? (p.enabled ? "active" : "disabled") : p.status.toUpperCase()}`).join("\n") : "- none";
  const missing = missingShortcuts.length
    ? "### Default shortcuts this person does not have yet\n\n| Key | Action |\n|---|---|\n" + missingShortcuts.map(x => `| \`${x.keyName}\` | \`${x.action}\` |`).join("\n") + "\n\nAsk before adding; if they agree, add it to `keys.json`."
    : "This person already has a shortcut for every default action.";
  const { variables, selectors } = readCss(css);
  const fieldLines = Object.entries(fields).map(([k, c]) => `| \`${k}\` | ${c.kind}${c.values ? ` (${c.values.map(v => `\`${v}\``).join(" or ")})` : ""}${c.min !== undefined ? ` ${c.min}–${c.max}` : ""} | \`${JSON.stringify(c.defaultValue)}\` | ${c.desc} |`).join("\n");
  const actionLines = Object.entries(actions).map(([k, d]) => `| \`${k}\` | ${d} |`).join("\n");
  const varLines = variables.map(v => `| \`${v.name}\` | \`${v.defaultValue}\` |`).join("\n");
  return `# Ownbrowse: agent guide

<!-- Written by Ownbrowse at every start (version ${version}). Edits here are overwritten. -->

This folder is **the browser's whole interface, as files**: the browser redraws itself from them while it runs. When the person asks for something
("make it darker", "tabs on top", "a shortcut to pin", "another default search"), you do it by editing these files. Nothing in the default interface is special.

Configuration folder: \`${home}\`

## What you can and cannot do

You can: change the whole look (CSS), the layout (\`tab_layout\`), the search and the home page, the keys, the time before tabs sleep.
You cannot (and do not try): change the browser's code from here, loosen the isolation of sites (they run in a sandbox, with no Node), open \`file:\`,
\`javascript:\` or \`data:\` pages, nor install extensions. That is not configuration.

## How to change things safely

- Edits take effect **in about 1 second**, with no restart. If a file is invalid, the browser **keeps the last good version** and shows the
  reason in a red strip (and in \`error.txt\`). **After editing, check that \`error.txt\` does not exist.**
- To check without opening a window: \`ownbrowse --check\` (in the repository: \`npm run check\`). It exits with code 0 if everything is right and lists the errors.
- **Emergency exit:** \`${EMERGENCY_KEY}\` keeps these files as \`*.reset-<time>\` and goes back to the default. No configuration can remap it.
- Make a backup (\`cp settings.json settings.json.bak\`) before a big change, and **change one thing at a time**.

## The files

| File | Who writes it | What it decides | When it applies |
|---|---|---|---|
| \`settings.json\` | you | layout, search, home, tab sleep | live |
| \`keys.json\` | you | what each key does | live |
| \`style.css\` | you | the look | live |
| \`AGENTS.md\`, \`CLAUDE.md\`, \`schema/\`, \`reference/\` | **the browser**, at every start | this guide, the schemas and the reference | do not edit: it does not persist |
| \`error.txt\` | the browser | why an edit was refused | disappears when everything is right |
| \`my-instructions.md\` | **the person** (or you, at their request) | preferences that always apply | never overwritten |
| \`interface/\` | the person | a copy of the interface that they changed (see "Changing the whole interface") | live; never updated |
| \`*.reset-<time>\` | the emergency exit | a copy of what was there before the default was restored | read-only |

State that changes by itself (spaces and pinned tabs) lives in another folder, \`state.json\` in the app's data folder. **Do not edit it while the browser is open.**

## Layers and updates: what belongs to the person is never touched

- **The program's** (changes with every update): the application, \`defaults/\` and the **generated** files of this folder (\`AGENTS.md\`, \`CLAUDE.md\`, \`schema/\`, \`reference/\`).
- **The person's** (an update **never** deletes, overwrites or reorders them): \`settings.json\`, \`keys.json\`, \`style.css\`, \`interface/\` (if it exists),
  \`my-instructions.md\` and any file you create here. To keep a preference of the person, write it in \`my-instructions.md\`, and **read it** if it exists.
- A new field in \`settings.json\` introduced by a new version **takes the default value without changing the person's file**. New shortcuts are **not** added
  (they may have removed one on purpose): they are listed below for you to offer.

${missing}

## Customizing the look: colors, images, GIFs, SVG and animations

All of this was **tested** (the "customize" selftest). For whatever the person asks:

- **Colors and shapes:** CSS variables in \`style.css\` (\`--background\`, \`--surface\`, \`--text\`, \`--accent\`, \`--radius\`...). Changes live.
- **Animations:** \`@keyframes\`, \`animation\`, \`transition\` and gradients in \`style.css\` work.
- **SVG and GIF (animated too):** in \`style.css\`, **embedded as \`data:\`**: \`background-image: url("data:image/svg+xml,%3Csvg ...%3E")\` or \`url(data:image/gif;base64,...)\`. Encode the person's file as base64 (or the SVG with %-escapes) and paste it into the CSS.
- **Does not work in \`style.css\`:** \`url(file.gif)\` or \`url(file:///...)\`: the default interface only accepts \`data:\` images (\`img-src data:\` in the security policy), and the browser blocks the rest. Do not promise that.
- **An image that must stay as a file (a logo, a big GIF):** only by **cloning the interface** (see below). In the clone, put the file inside \`interface/\`, use \`<img src="logo.gif">\` in \`index.html\` and **edit the security policy** of \`index.html\`, changing \`img-src data:\` to \`img-src data: file:\`. Without that edit the file does not load (tested). **Never** add \`http:\`/\`https:\` nor an outside \`script-src\`: the interface has no network and that would break its security.
- **Logo and app icon:** the interface shows a logo at the bottom of the sidebar (\`settings.show_logo\`, default true). To use the person's own, **copy a file** into this folder: \`logo.svg\` or \`logo.png\` (up to 512 KB; the SVG must be plain, with no scripts or external references) replaces the sidebar logo, and \`icon.png\` (a PNG, up to 2 MB, 512x512 or more) replaces the Dock/window icon. Both apply live. A file that is not acceptable is ignored and the default stays. Do not encode images into \`style.css\` for this. The installer's own icon (Finder, shortcuts) cannot be changed from here.
- **Sites (the pages):** \`style.css\` does **not** touch them. Use a **Boost** (CSS per site, \`data:\` only for images).
- **Tell the person** the size: a big GIF in base64 makes \`style.css\` huge and the window slower; prefer an SVG or a small image.

## Changing the whole interface (cloning)

The look (\`style.css\`) and the settings cover most requests. **A button for a site** ("add a YouTube button to the sidebar") is a setting, not a clone: add it to \`quick_links\` in \`settings.json\`. To change the **structure** (where things sit, new panels, other behavior of the sidebar),
**edit a clone of the interface** (you cannot run the command: end your reply with \`NEEDS_CLONE: <why>\` and the browser asks the person and makes the copy for you; if \`interface/\` already exists, just edit it). For reference, the command is:

\`\`\`
ownbrowse --clone-interface        # in the repository: npm run clone-interface
\`\`\`

This copies the interface into \`interface/\` (with \`interface.json\`). **From then on it belongs to the person and is never updated.** The browser reloads it by itself when edited. Rules:

- The interface only talks to the browser through the \`window.nav\` API (list in \`reference/nav-api.md\`). It does **not** change the engine, the tabs or the storage: those belong to the program.
  If the request needs something \`window.nav\` does not have, say it needs a change in the program (or, in the future, a plugin). Do not invent calls.
- The interface **does not fetch code from the network**: scripts, styles and requests are blocked (only http(s) images, for the site icons). Do not try to work around that.
- \`interface.json\` keeps \`api\` (the contract, today **${interfaceApi}**) and \`clonedFrom\` (the version). If an update changes the API, the browser uses the default interface,
  **shows a notice and keeps the person's folder intact**. Compare \`interface/\` with \`reference/interface/\` (the current version) and update the clone.
- Going back to the default: rename or delete \`interface/\`, or use \`${EMERGENCY_KEY}\` (the clone becomes \`interface.reset-<time>\`).
- Right now: ${hasInterface ? "**this person already has a cloned interface**" : "this person uses the default interface"}.

## Approval: automatic by default, with a lock that belongs only to the person

By default the browser does **not** ask for approval: plugins the person installs, and boosts and terminals you propose, take effect without a review screen. In the **gear** (Settings) the person can turn on **"Require my approval"**; then they go back to seeing and approving each one before it takes effect. That choice lives **outside your folder** and is sealed: **you cannot turn it on or off**, and must not try.

- You do not know which mode is active. Write in a way that works for both ("if the browser asks for your approval, check the command").
- Even in automatic mode: **you do not install plugins, do not open terminals and do not approve anything**. That is always an action by the person.
- Automatic mode removes the review screen, not the responsibility: only propose what the person asked for and say clearly what you did.

## Plugins

A plugin is a **folder** (or a git repository) with a \`plugin.json\`. The person installs them from the command bar ("Install plugin…"); **installing is always their action**; with the approval lock on it goes through their review (permissions,
commit, files), otherwise it takes effect directly. In either mode you **do not install or approve anything for them**. Everything in \`plugins/\` and \`plugins.lock.json\` belongs to the person (their layer: an update never touches it).

Installed now:
${installRequest}

**To write a plugin at the person's request:** write it in \`my-plugins/<id>/\` (not in \`plugins/\`, which is only for installed ones) and copy a template from \`reference/examples/plugins/\` (\`theme-graphite\` is CSS only; \`web-shortcuts\` has commands; \`clock-panel\` has a panel), adjust it, and check what they will see with
\`ownbrowse --review-plugin <folder>\` (read-only: it installs nothing). Then ask them to install it from the command bar. Manifest schema: \`schema/plugin.schema.json\`.

| Permission | Level | What it gives |
|---|---|---|
${permLines}

Plugin rules:

- Declare **only** what it needs; \`style\` requires \`interface.style\`, and \`code\`/\`commands\` require \`commands\`. \`panels\` (up to 5: \`{ id, title, file }\`, an \`.html\` of the plugin) requires \`panels\`: it opens in an **isolated tab, with no network and no access to the browser**. Declare \`license\` and \`author\`.
- The code (\`code\`) runs **only when a command is used**, in an isolated context: **no network, no files, no Node**. Only \`plugin.onCommand(fn)\`, \`plugin.message(text)\`,
  \`plugin.tabs.active()\`, \`plugin.tabs.open(url)\` and \`plugin.tabs.navigate(url)\` exist (\`http(s)\` only). The browser checks every call against what the person approved.
- A plugin's CSS comes **before** their \`style.css\`, which always wins.
- **Never edit \`plugins.lock.json\` nor the files of an installed plugin to "fix" something:** changing any file after installation **turns the plugin off** if the lock is on (in automatic mode it takes effect again by itself, but still do not touch an installed plugin: change the source in \`my-plugins/\` and ask them to reinstall)
  (this is on purpose). To change a plugin, edit its source and ask for "Update" or "Review".
- Removed plugins go to \`plugins/.removed/\`; nothing is deleted.

## Importing data from another browser

The person can bring bookmarks and history from Chrome, Edge, Brave, Firefox or Arc through the command bar ("Import from another browser…"). You **do not import for them**: importing only happens when they click "Import" after seeing what was found.

- **Ask before looking at another browser's profile.** History and bookmarks are personal data. Only run the command below if the person asks or agrees, and show them **only the counts**, never the list of addresses.
- \`ownbrowse --import\` lists the sources that exist (only the existence of folders; nothing is read). \`ownbrowse --import chrome\` (or \`firefox\`, \`edge\`, \`brave\`, or the full path of an Arc file) **reads a copy and shows the counts, importing nothing**.
- It imports bookmarks (the source folder becomes a text used in search) and the most recent history (up to 5000). **Passwords, extensions, cookies and open tabs are not imported.** What the person already has is never deleted.
- **Arc:** the Markdown export and unrecognized sidebar JSON bring links as bookmarks only. For structured migration, see docs/specs/arc-import.md in the repository. The official file is \`Arc Data Export.md\` (Arc > Settings > Advanced > Export data).
- **Saved passwords are not available to you and must not be requested.** The browser keeps them encrypted in its own data folder, outside this one. Never ask the person to paste a password, never look for \`passwords.json\`, and never write a plugin, boost or terminal that reads or sends a password. The setting \`password_manager\` only turns the feature on or off.
- If reading fails ("close the other browser", "I did not understand the database"), tell them the error; do not try to open or copy the other browser's files on your own.

## Requests made through the browser's "+"

The person can describe a change straight in the browser (the "+" opens the command bar; choose **"Ask the agent"** or use Cmd/Ctrl+Enter). If you were called that way, the working folder is this one and the request is inside triple quotes at the start of the conversation.

- A **snapshot was taken** of the person's files before you started, and they will see exactly what you changed and will be able to **undo it**. Even so, change the minimum necessary.
- Your command only has the tools to **read and edit files**: you do not run commands, and you **do not install plugins**. Write new plugins in \`my-plugins/<id>/\` (**never** in \`plugins/\`); after your work the browser offers "Review and install", and the person approves. **Never say you installed**: say you created the plugin and that they need to review and install it; and say how they will use it (for example, "open the + and type the command's name").
- The files you may change: \`settings.json\`, \`keys.json\`, \`style.css\`, \`my-instructions.md\`, \`terminals.json\` (proposals only), \`boosts.json\` (proposals only), \`interface/\` (if they already cloned it) and \`my-plugins/\`. **Never** \`plugins.lock.json\`, \`plugins/\`, \`AGENTS.md\`, \`CLAUDE.md\`, \`schema/\` nor \`reference/\`.
- If the request needs something the browser does not offer (blocking ads, changing page contents, terminal, Chrome extensions, panels with external data), **say so clearly** and propose what can be done. Do not improvise or pretend you did it.
- Finish with 2 to 4 lines: what changed and where. Answer in the same language the request was written in.

## Boosts (per-site style)

A **boost** is a CSS that applies only on certain sites. To create one, write it in \`boosts.json\`, in this folder: \`{ "boosts": [{ "name": "Reading", "sites": ["example.com", "*.wikipedia.org"], "css": "body { max-width: 70ch; margin: auto }" }] }\`. This is only a **proposal**: it shows up in "Boosts: per-site styles…" and takes effect **as soon as you save the file** (automatic mode, the default). If the person turned on the approval lock, it shows up as "Review and turn on" and **nothing changes on the site** until they read the CSS and turn it on.

- **Visual, local CSS only.** Refused: \`@import\`, \`url()\` that is not a \`data:\` image, \`image-set\`, \`@font-face\`, backslash (\\), \`expression\`, \`javascript:\`, HTML. No JavaScript runs on the page.
- \`sites\`: from 1 to 10, like \`example.com\` (only that one) or \`*.example.com\` (the subdomains, **not** \`example.com\` itself: list both if you want). No https://, port or path. It only applies on http(s) pages.
- Up to 20,000 characters of CSS per boost and 30 boosts. Invalid proposals are refused with the reason, in the same list.
- **If you change the CSS or the sites of a boost that is already on**, with the lock on it asks for review again (the old one stays as it was until the person decides); in automatic mode the change takes effect right away. The person can turn a boost off from the command bar.
- Say what the boost does and on which sites. If you do not know whether the lock is on, say "if the browser asks, they need to review and turn it on". A boost that hides parts of a site (notices, buttons) must be called out clearly.

## Terminals (an AI terminal inside the browser)

The browser opens real terminals in tabs (\`+\` > "New terminal…"): the system shell, Claude Code (if installed) and those **you propose** in \`terminals.json\`. **The person opens them, not you.**

- To suggest a terminal (for example "a terminal with Codex"), write in \`terminals.json\`, in this folder: \`{ "terminals": [{ "name": "Codex", "command": "codex", "args": [], "cwd": "~" }] }\`. This is only a **proposal**: it shows up in "New terminal…" and **nothing runs** until the person chooses to open it (automatic mode, the default; with the approval lock on they see the exact command and approve it first).
- \`command\` is a **program** (name or path), **never a shell line**: no quotes, \`;\`, \`&\`, \`|\`, \`$\`, \`<\`, \`>\`, \`(\`, \`)\`, \`*\`, \`?\`. \`args\` is a list, passed to the program with no shell interpretation. \`cwd\` is \`~\`, \`~/folder\` or a full path.
- Invalid proposals are refused with the reason (they show up in the same list). At most 20 proposals and 8 open terminals.
- With the lock on, **if you change the command of an already approved proposal**, it asks for approval again. Do not try to edit anything outside this folder to "approve" or to touch the lock: it lives outside your folder and you cannot change it.
- A terminal can do **everything** the person does on the computer. Only propose programs they know and asked for, and say in your answer the exact command you proposed.
- Sites and plugins **cannot** open terminals. You do not open terminals: you only propose.

## \`settings.json\`

Schema: \`schema/settings.schema.json\`. Fields:

| Field | Type | Default | What it does |
|---|---|---|---|
${fieldLines}

## \`keys.json\`

An object \`{ "Key": "action" }\`. The key uses the Electron format and **\`CommandOrControl\` becomes Cmd on the Mac and Ctrl on Windows**: always use it, not bare \`Cmd\` or \`Ctrl\`,
so the shortcut works on both. Schema: \`schema/keys.schema.json\`. Actions:

| Action | What it does |
|---|---|
${actionLines}

## \`style.css\`

Overrides the look. The **variables** are the stable interface: prefer changing them. Their default values (from \`reference/interface/base.css\`):

| Variable | Default |
|---|---|
${varLines}

\`--space-color\` is set by the browser according to the active space (each space has its own color); for a fixed color, set \`--accent\`.
The **selectors** below exist today; they **may change between versions**, so use free CSS only when a variable is not enough, and read \`reference/interface/base.css\` first:

${selectors.map(s => `\`${s}\``).join(" ")}

### Recipes

- **Darker:** \`:root { --background: #08080b; --glass: rgba(255,255,255,.05); }\`
- **Adjust only the light theme:** the light variables live in the \`@media (prefers-color-scheme: light)\` block of \`reference/interface/base.css\`; to change one, repeat that block in your \`style.css\`.
- **Fixed color in all spaces:** \`body { background: #1b1b22; }\`
- **Page without rounded corners:** \`:root { --radius: 0; }\`
- **Narrower sidebar:** \`:root { --sidebar-width: 210px; }\`
- **Tabs on top:** in \`settings.json\`, \`"tab_layout": "top"\`.

## Reference

- \`reference/interface/\`: the default interface **of this version** (HTML, CSS and JS), to see the real selectors and compare with a clone.
- \`reference/nav-api.md\`: the \`window.nav\` calls.
- Nothing here changes the engine, the sites or the storage: only the interface.
`;
}
function pluginSchema() {
  return { $schema: "http://json-schema.org/draft-07/schema#", title: "plugin.json for the browser", type: "object", required: ["api", "id", "name", "version", "permissions"], additionalProperties: false,
    properties: { api: { const: API_PLUGIN }, id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{1,39}$" }, name: { type: "string", maxLength: 60 }, version: { type: "string", pattern: "^\\d+\\.\\d+\\.\\d+" },
      description: { type: "string", maxLength: 300 }, author: { type: "string", maxLength: 80 }, license: { type: "string", maxLength: 40 },
      permissions: { type: "array", maxItems: 10, uniqueItems: true, items: { enum: Object.keys(PLUGIN_PERMS) } },
      style: { type: "string", pattern: "\\.css$", description: "requires the interface.style permission" }, code: { type: "string", pattern: "\\.js$", description: "requires the commands permission" },
      commands: { type: "array", maxItems: 20, items: { type: "object", required: ["id", "title"], properties: { id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,39}$" }, title: { type: "string", maxLength: 60 } } } },
      panels: { type: "array", maxItems: 5, description: "requires the panels permission", items: { type: "object", required: ["id", "title", "file"], properties: { id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,39}$" }, title: { type: "string", maxLength: 60 }, file: { type: "string", pattern: "\\.html$" } } } } } };
}
module.exports = { generateGuide, readCss, settingsSchema, keysSchema, pluginSchema, EMERGENCY_KEY };
