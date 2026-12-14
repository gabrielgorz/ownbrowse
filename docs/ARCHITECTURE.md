# Ownbrowse architecture

> This document has two layers, always marked:
> **[TODAY]** exists in the code and is covered by tests. **[PROPOSAL]** is a design we want to discuss with the community; none of it is implemented.
> When something was not verified, it says **[TO CONFIRM]**.

## 1. What it is, and for whom

An open-source browser that runs on macOS, Windows and Linux, whose **interface is made of files** that the user (or their AI agent)
edits, and that the community can extend with **plugins installed through git**. The interface inspiration is Arc (sidebar, spaces, command bar);
the configuration inspiration is Herdr (the interface as files, and a guide the program itself writes for the agent).

### Principles

1. **Offline by default, with one disclosed exception.** No account, no telemetry, no cloud sync. The exception is the update check (on by default, notify-only, see below): once a day it asks GitHub for the latest release, which sees an IP address and nothing else, and it can be turned off in the gear or with `"check_updates": false`. Everything that talks to the network is the user's browsing and whatever they turn on.
2. **The user is in charge.** Every setting is a file of theirs, which no update overwrites.
3. **Security before convenience.** Sites and plugins are third-party code and run isolated. Whatever can hurt the user needs a declared, approved permission.
4. **Light.** The weight of Chromium is unavoidable; everything else has a measured budget (section 9).
5. **Community first.** Creating, sharing and installing an improvement must be trivial, and reviewable before it runs.

### Out of scope (decided)

Sync between users and collaborative boards (the "cloud" part of Arc); Chrome extensions (partial support in Electron and a big attack surface);
an account, login or service of our own; built-in AI that sends data to a project server.

## 2. Overview

**[TODAY]** Electron (Chromium + Node). Three kinds of process:

```
┌───────────────────────── main process (main.js) ───────────────────────────────┐
│  window · tabs · spaces · menu/keys · config · state · sleeping tabs          │
│  the only part with system access (files, window). Validates EVERYTHING it gets│
└──────────┬───────────────────────────────┬────────────────────────────────────┘
           │ IPC (channels, see §4)        │ creates/destroys
┌──────────▼──────────┐          ┌─────────▼─────────┐   ┌───────────────────┐
│ interface (shell/)  │          │ tab 1 (site)      │   │ tab N (site)      │
│ its own HTML+CSS+JS │          │ sandbox, no Node  │   │ sandbox, no Node  │
│ only sees window.nav│          │ passwords preload │   │ passwords preload │
└─────────────────────┘          └───────────────────┘   └───────────────────┘
```

| File | Role |
|---|---|
| `src/main/main.js` | main process: window, tabs, spaces, persistence, config watcher, selftest and measurement |
| `src/preload/preload.js` | the **only** bridge between the interface and the main process (`window.nav`) |
| `src/main/url.js` | tested pure rules: resolve an address, allowed schemes, validate config and state; the **single source** of the key actions and the settings fields |
| `src/main/guide.js` | generates the agent guide from `src/main/url.js` and the CSS |
| `src/main/history.js`, `src/main/downloads.js`, `src/main/permissions.js`, `src/main/bookmarks.js`, `src/main/favicon.js` | tested pure rules: history, a safe downloaded file name, site permissions, bookmarks, icon type and size |
| `src/main/agent.js` · `src/main/agenthost.js` · `src/main/seals.js` | asking the agent for a change: pure rules (request, prompt, command, diff) · approval, snapshot, execution and undo · HMAC seals of the approvals |
| `src/main/importer.js` · `src/main/importhost.js` | import: pure rules for format, cleaning and merging · profile discovery, safe copy and SQLite reading |
| `src/main/plugins.js` · `src/main/pluginhost.js` · `src/preload/plugin-preload.js` · `examples/` | plugins: pure rules (manifest, permissions, paths, origin, hash, diff, lock) · quarantine, install and isolated execution · the plugin's only bridge (`window.plugin`) · template plugins |
| `src/main/terminals.js` · `src/main/terminalhost.js` · `src/preload/terminal-preload.js` · `src/main/ptyboot.js` · `src/terminal/` | embedded terminal: pure rules for profiles · pty, approval and tab · the xterm page and its bridge · native module loading and proof |
| `src/main/boosts.js` · `src/main/boostshost.js` · `src/main/archive.js` · `src/main/archivehost.js` · `src/main/notes.js` · `src/main/noteshost.js` · `src/main/securityhost.js` | per-site CSS, tab archive, notes and the approval lock (§8) |
| `src/shell/` | the interface (HTML, CSS, JS with no framework, no `innerHTML`) |
| `defaults/` | the default configuration, seeded into the user's folder only if missing |

Each tab is a `WebContentsView`. Its page is drawn by the main process **on top of** a rectangle (`#content`) that the interface measures and reports
(`area`). An important technical consequence: a native view covers anything in the interface, so the **command bar hides the page** while it is open.

The built-in interface can move one loaded HTTP(S) tab from a regular space to a resizable, always-on-top window. Both windows use the tab's existing view and session. Closing the floating window returns the tab, and splitting with it docks it first. Idle suspension and archiving skip the floating tab.

## 3. Data and where it lives

**[TODAY]**

| What | Where | Who writes | Note |
|---|---|---|---|
| `settings.json`, `keys.json`, `style.css` | `~/.config/ownbrowse` (`OWNBROWSE_HOME` changes it) | user or agent | apply live (<1 s); invalid = keeps the last good version and shows the error |
| `AGENTS.md`, `CLAUDE.md`, `schema/`, `reference/` | same folder | **the browser**, at every start | generated from the code, never out of date |
| `my-plugins/` | same config folder | the person (or the agent, at their request) | plugins written and **not yet installed**; never executed |
| `agent.json`, `seal-key`, `changes/` | the app's data folder (**outside** the folder the agent writes to) | the browser | the sealed approval of the agent's command, the seal key (0600) and the before/after snapshots of each request (keeps the last 20) |
| `plugins/`, `plugins.lock.json` | same config folder | the browser, **at the person's request** | their layer: installed only with their approval; tampering turns the plugin off (§6.5) |
| `favicons/` | the app's data folder | the browser | cached site icons; fetched by the **main process**, not by the interface; pruned after 60 days |
| `interface/`, `my-instructions.md` | same config folder | **the person** | their layer (§5.1): never touched by an update |
| `state.json` (spaces, pinned tabs and open tabs) | the app's data folder | the browser | read with defensive cleaning (`cleanState`): color, schema and size validated |
| `history.jsonl` | the app's data folder | the browser | only on this computer; `settings.history: false` stops recording; "Clear the history" in the command bar wipes it |
| cookies, cache | the app's data folder (Chromium) | Chromium | **one session per space** (`persist:space-<id>`), like separate profiles; `session_per_space: false` merges them. **[TO CONFIRM]** that the session persists between app launches (the test covers isolation between spaces, not persistence) |
| `permissions.json` | the app's data folder | the browser | "remember" decisions per site; read with cleaning (`cleanPermissions`) |
| `bookmarks.json` | the app's data folder | the browser | global bookmarks (not per space), with an optional `folder` (coming from an import); written through a temporary file + rename, so it is never half-written |
| `passwords.json` | the app's data folder (**outside** the folder the agent edits) | the browser | saved logins (§8.1): only the origin is plain; username, password and note are sealed with the OS keychain (`safeStorage`); 0600, written through tmp + rename; a corrupt file is moved aside (`passwords.json.corrupt-<time>`) |
| `security.json`, `terminals-approved.json`, `boosts-approved.json`, `archive.json`, `notes/` | the app's data folder | the browser | the approval lock, approved terminals and boosts (all sealed), the tab archive and the notes (§8) |
| downloads | the system's Downloads folder | the browser | the file name comes from the site and is sanitized (never leaves the folder); no prompt window |

`state.json` has a `version` field (today 2: version 2 added the open tabs; a version 1 file reads as no open tabs). A file from a **newer** version than the app is kept aside (`state.json.future-version-<time>`) instead of being read or overwritten.

Known gaps: no extensions (decided), no DRM video, passkeys unconfirmed, no sync.

## 4. Trust boundaries

**[TODAY]** Four levels, from most to least trusted:

| Level | Who | Can | Cannot |
|---|---|---|---|
| 1. Main process | the browser's code | everything | — |
| 2. Interface (`src/shell/`) | the browser's code | call the `window.nav` channels | Node, files, **any network** (icons arrive ready from the main process), navigate away |
| 3. User config | the user and their agent | change validated values | run code |
| 4. Sites | anyone | run JS in the page | Node, the interface, `file:`/`javascript:`/`data:` schemes |

Measures already in force and tested: `sandbox`, `contextIsolation`, `nodeIntegration: false` on all content; a CSP on the interface (`default-src 'none'`); the interface never navigates
nor opens a window; `will-navigate` and `window.open` filtered by `isAllowed()` (only `http:`/`https:`); the interface swaps DOM, never `innerHTML`.

The IPC channels (the full list is generated into `reference/nav-api.md`) receive untrusted data and **validate in the main process**: `open` goes through `resolve()`, `action` accepts a fixed list,
`download-show` only acts on a download the app itself created, search limits the text size, and `bookmark-toggle`, `permission-revoke` and `site-permissions` always act
on the **active tab** (the interface does not choose which site); `plugin-decide` only installs what went through quarantine; `import-read` only accepts a source that was **discovered** (by id) or a full-path `.md`/`.json` file, and `import-apply` only writes with `bookmarks === true` and/or `history === true`; `agent-ask` validates the request (1 to 2000 characters, no control characters), only runs with a valid **sealed** approval and **one request at a time**, and `agent-undo` only accepts the id of a snapshot the app itself took (`/^\d{10,16}$/`). There are also 2 channels **on the plugin side** (`plugin-api` and `plugin-error`), of a lower trust level, in which each call is checked against the approved permissions (§6). **Rule for new commands:** one line in `src/preload/preload.js`, a handler in `src/main/main.js` that validates the input, and a test.

The built-in interface opens native dialogs for Arc exports and local plugin folders. The main process validates the selected input and sends it straight to the existing import preview or plugin approval flow. Canceling does neither. Password CSV import and export retain their separate native dialogs and consent flow.

**Page assistant.** The built-in shell offers Ask and Navigate for the active, non-private site tab. The initial capture is limited to visible text and selection within the active tab’s viewport, with eligible link labels in Navigate mode. The assistant uses the AI agent selected in Settings and the same discovery as the customization agent. After a separate, session-only approval of its exact commands, the main process sends the context through stdin to a fresh CLI process in a temporary directory. The CLI uses its existing sign-in. Claude Code on macOS and Linux requires 2.1.293 or newer in the 2.1 series, a personal subscription, and no detected managed configuration. Its restricted safe mode disables tools, customizations, and persistence. Codex CLI on macOS and Linux requires 0.177.4. Its ephemeral profile disables tools with external capabilities and denies all file access to any remaining tool such as the patch handler. A startup check rejects managed requirements that could override those restrictions. Gemini CLI on macOS and Linux requires 0.73.0 and the existing file-backed Google OAuth login. It runs with a disposable home, a private deny-all admin policy, and hooks, extensions and tool discovery disabled. The existing OAuth file is used as the credential source, and any refreshed credentials and session files go to the disposable home. Managed hosts and encrypted credential storage are unavailable for this profile. Copilot CLI is shown as incompatible until its headless profile can guarantee the same isolation. Auto keeps the existing discovery order and reports an incompatible selection directly. Navigate can follow up to two same-origin reading links through stateless HTTP requests outside the browser session. Each request omits cookies and authentication, validates redirects before following them, and accepts only bounded HTML. Public HTML is filtered and parsed in an inert template without executing site scripts, applying site styles, submitting forms or loading subresources. Extracted text and link labels are sent to the selected CLI's model provider. Static extraction can include text that site CSS would hide, so its output can differ from the rendered page. The original tab stays in place and the user can open the last public page manually in a new tab. Route classification and initial viewport capture use conservative heuristics. Unusual overlays or styles can defeat visual inference, and a server can attach side effects to a public GET.

**Site permissions** (camera, microphone, location, notifications): Electron **approves everything** if nobody handles the request, so the browser decides at three levels
(`src/main/permissions.js`): what does not expose the person is allowed (`fullscreen`, `clipboard-sanitized-write`, `pointerLock`); what they can decide (camera/microphone, location, notifications,
clipboard reading, MIDI) **becomes a request in the sidebar**, with "Remember for this site", a queue of up to 5 and cancellation if the tab closes; **everything else is silently denied**.
The remembered decision is kept per origin in `permissions.json`, and "Revoke the permissions of <site>" in the command bar erases it. **Not tested:** real camera and microphone
(they depend on hardware and on the operating system's permission); the test covers the flow with notifications. The macOS installer declares the camera and microphone usage texts.

**Emergency key:** `Control+Alt+Shift+Escape` keeps the current config (`*.reset-<time>`) and goes back to the default. It is fixed: the validator refuses to remap it.

## 5. Configuration as a product, and the agent guide

**[TODAY]** The user changes the browser by asking their agent ("make it darker", "tabs on top"). What makes that reliable:

- Every field and every action has a **single source** in `src/main/url.js` (`SETTINGS_FIELDS`, `ACTION_DESCRIPTIONS`). The validator, the guide and the JSON Schemas read from there. Tests fail if they diverge.
- The guide (`AGENTS.md`) is regenerated at every start: actions, fields, CSS variables with default values, selectors, recipes, security rules and the emergency exit.
- `ownbrowse --check` validates without opening a window (code 0/1) and `error.txt` shows why an edit was refused.
- The CSS **variables** are the stable interface. The **selectors may change** between versions, and the guide warns about it.

Rule for contributing: when adding an action or field, register it in `src/main/url.js`, implement it in `src/main/main.js` and run `npm test` + `npm run selftest`.

### 5.1 Layers and update policy **[TODAY]**

The project's premise: **the person (or their AI) can change anything in the browser, and an update never undoes it.** The model is Herdr's: what ships from the factory belongs to the
program; what the person creates or **clones is theirs and is never updated**.

| Layer | What it is | An update may… |
|---|---|---|
| **The program's** | the application, `defaults/`, the **generated** files of the config folder (`AGENTS.md`, `CLAUDE.md`, `schema/`, `reference/`) | replace |
| **The person's** | `settings.json`, `keys.json`, `style.css`, `interface/` (clone), `my-instructions.md`, and everything they create in the folder | **never** delete, overwrite or reorder |

Guarantees, each covered by a test:

- **Seed only what is missing:** the default never overwrites an existing file.
- **A new setting, with no rewrite:** a version that introduces a field makes the field apply **with the default in memory**; the person's file stays byte for byte the same.
- **New shortcuts are not imposed:** they may have removed one on purpose. The guide **lists** them ("Default shortcuts this person does not have yet") for the agent to offer.
- **`my-instructions.md`:** preferences that always apply; the guide says to read it, and nothing overwrites it.
- **Emergency with no loss:** `Control+Alt+Shift+Escape` moves the config and the clone to `*.reset-<time>`; nothing is deleted.

**Cloneable interface.** Colors and layout cover most requests. To change the **structure**: `ownbrowse --clone-interface` copies the interface into `interface/` with an
`interface.json` (`api` and `clonedFrom`). From then on the clone belongs to the person, reloads by itself when edited, and is **never updated**. The interface only talks to the program through `window.nav`
(list generated in `reference/nav-api.md`) and stays sandboxed.

- **Contract (`API_INTERFACE`):** when an update changes `window.nav`, the number goes up. A clone for another API is **not loaded**: the browser uses the default interface, shows a
  notice and **keeps the person's folder intact**; they compare `interface/` with `reference/interface/` (the current version) and update the clone.
- **The interface never fetches code from the network**, even if a clone removes the CSP: scripts, styles and requests are cancelled by the main process; only http(s) images (favicons) get through.
- **Boundary:** the interface changes what you **see and how you interact**; tabs, sessions, storage and the engine belong to the program. A request that needs a command `window.nav`
  does not have requires a change in the program, and after phase 3, a plugin.
- **Personalizing the look** (colors, SVG/GIF as `data:`, CSS animations) works in `style.css`; an image as a **file** only works in a clone whose CSP was edited on purpose. All of this is covered by the "customize" selftest.

Rule for contributing: when adding an action or field, register it in `src/main/url.js`, implement it in `src/main/main.js` and run `npm test` and `npm run selftest`. **When changing `window.nav` (`src/preload/preload.js`)
incompatibly, bump `API_INTERFACE` in `src/main/layers.js` and say so in the release note.**

### 5.2 Asking the agent for a change, through the "+" **[TODAY, v0]**

The "+" opens the command bar; typing a text shows **"Ask the agent: «…»"** (or Cmd/Ctrl+Enter to ask directly). The person describes what they want different and the browser asks **their** AI agent to make the change in the files of their layer (§5.1).

**[TODAY, experimental]** GitHub Copilot CLI is opt-in in the AI agent picker and reuses this flow and the CLI's existing sign-in. The prompt is piped to the executable from the configuration folder. Ownbrowse offers only file tools, turns off built-in MCP servers and automatic plugin discovery, requests that the runtime not spawn processes, and keeps the default path checks with no implicit temp-directory access. This is not OS containment. Existing global or managed hooks and configured MCP can still be loaded, and the CLI can store local sessions. No signed-in model turn has been tested. The token/preview bridge was removed in interface API 3. The packaged SDK probe and Windows terminal shortcut are unchanged.

**What happens, in order**
1. **Approval of the exact command (first time only):** the browser finds `claude` (in the `PATH` or, if the app was opened from Finder, by asking the login shell) and shows the full command and what it will be able to do. It only counts after "Approve".
2. **Snapshot before:** copies the person's layer (`settings`, `keys`, `style.css`, `my-instructions.md`, `interface/`, `plugins/`, `my-plugins/`) into the **app's data folder, outside the folder the agent writes to**.
3. **Execution:** `claude -p --tools Read,Edit,Write,Glob,Grep --permission-mode acceptEdits --no-session-persistence --setting-sources project --disable-slash-commands`, in the config folder, **with no shell**, with the request and the rules over **standard input** (never as an argument). No `Bash`: the agent **does not run commands**. A 5-minute limit and a Cancel button.
4. **Result:** what the agent said and **the file-by-file diff** (new, changed, removed). The change already applies live (automatic reload).
5. **Keep or Undo:** Undo puts the layer back as it was and moves what the agent created to `removed-on-undo/`: **nothing is deleted**. Esc never undoes.

**A plugin created by the agent:** it writes into `my-plugins/<id>/` (never `plugins/`), and the browser offers "Review and install", which falls into the **same human review** as §6.5. The agent installs nothing.

**Sealed approvals (a fix for a hole this feature made concrete).** `plugins.lock.json` lives in the folder the agent writes to. Without protection, a tricked agent could edit a plugin, **recalculate the hash and rewrite the lock**, and the "approval" would pass. Now the lock and the agent's approval
carry an **HMAC seal** whose key lives in `seal-key` (mode 0600), **in the app's data folder, outside the folder the agent writes to**. A lock without a valid seal = **all plugins off** until they are reviewed again, and approving one plugin **does not bless the others** of an untrusted lock. Covered by a test (recalculated hash + added permission + deleted seal).

**Honest limits**
- **The real Claude Code does not run in the selftest:** it is proven with a fake agent (a script that edits files). **Verified in real use, in a single macOS session (2026-12-01, Claude Code 2.1.293; the person's report and a check of the files the browser keeps):**
  - the approval was sealed with the exact command;
  - style requests finished (code 0) changing **only `style.css`**, and a following request **replaced** the previous rule instead of stacking another;
  - **cancel** really killed the agent (code 143), with no changes;
  - **Undo** gave the file back as it was (`undone: true`);
  - a plugin request generated the files in `my-plugins/<id>/` and **the person reviewed and installed it through the panel**, with the lock sealed and the permissions approved;
  - the generated files (`AGENTS.md`, `schema/`, `reference/`) were not touched.
  **Real use also found two defects the selftest did not catch**, both fixed: cancelling showed "[Agent] undefined" (the test only cancelled through the API, never through the screen), and the install notice only said "installed", without saying what, how to use it or where (now it says the name, the commands, the folder and how to remove it).
  **Not yet exercised with the real Claude Code:** running the installed plugin (the "Open Hacker News" command was installed, but there is no record that it was used), and a request the agent **refuses** because it needs something the browser does not have. One person's session is not proof that it always works.
- **Confinement to this folder is Claude Code's**, not ours: `acceptEdits` only accepts editing inside the working folder, and `--tools` removes `Bash`. If that fails, the snapshot and the undo only cover the person's layer, **not the rest of the computer**.
- The seal protects against an agent **confined to the config folder**. An agent with full access to the computer reads the key, and no seal stops it.
- Only **Claude Code** (what I can verify). Other agents were not tested and **there is no way to point to an arbitrary command** without going through the approval.
- It spends the use of the person's Claude account and takes ~10 to 60 s. There is no detailed progress (only a counter).
- It only covers levels 1 to 3 (configuration, plugin, cloned interface). It does not add capabilities the program does not have.
- On Windows it only accepts `claude.exe` (a `.cmd` would need a shell). It never ran on Windows nor on Linux.

## 6. Plugins **[TODAY, v0]**

This is the project's riskiest decision: a third-party plugin in a browser sees what the person opens. The design starts from **untrusted code, isolated by default, with declared
permissions, approved by a person and pinned to a hash**. Version 0 covers **themes, commands and panels**; the rest remains a proposal (marked).

| Exists and has a test | Does not exist yet |
|---|---|
| validated manifest, permissions, quarantine, review, lock with a hash | fixed side panels, per-site "boosts" with JS (`pages.*`), the `terminal` and `network:<host>` permissions |
| install by folder or git (https), update, remove, review | a curated list to discover plugins; signing; a CPU/memory budget |
| themes (CSS), commands (isolated JS, no network) and panels (an isolated page, no network) | `brew`/a plugin store; plugins that touch pages |
| tampering turns the plugin off until the person reviews (with the lock on) | |

### 6.1 What a plugin is

A folder (or git repository) with a `plugin.json` at its root. The templates are in `examples/plugins/` (`theme-graphite`, CSS only; `web-shortcuts`, commands; `clock-panel`, a panel) and, once the app is installed, in `reference/examples/`.

```json
{ "api": 0, "id": "web-shortcuts", "name": "Web Shortcuts", "version": "1.0.0", "description": "…", "author": "…", "license": "MIT",
  "permissions": ["commands", "tabs.read", "tabs.control"], "code": "commands.js",
  "commands": [{ "id": "open-hn", "title": "Open Hacker News" }] }
```

`api` is the version of the plugin contract (today 0); the browser refuses one it does not know. The validator (`src/main/plugins.js`) **discards unknown fields**, refuses an unknown permission, requires coherence
(`style` needs `interface.style`; `code` and `commands` need `commands`, and one does not exist without the other; `panels` needs `panels`) and only accepts simple paths inside the folder (no `..`, no leading slash, no `.git`).

### 6.2 Kinds

| Kind | What it does | State |
|---|---|---|
| **Theme** | CSS for the interface, **before** the person's `style.css` (theirs always wins) | TODAY |
| **Command** | items in the command bar; the code runs **only when the command is used** | TODAY |
| **Panel** | an `.html` page of the plugin in an isolated tab: no network, no browser bridge (§8.1) | TODAY |
| Per-site boost with JS · Terminal | JS inside pages · terminals | PROPOSAL |

### 6.3 Permissions

A single source in `src/main/plugins.js` (the review, the guide and the JSON Schema read from there). Every plugin call is checked by the main process against what the person **approved**, and never against the manifest.

| Permission | Gives access to | Level |
|---|---|---|
| `commands` | items in the command bar and isolated code (no network, no files) when used | low |
| `tabs.read` | title and address of the active tab | medium |
| `tabs.control` | open pages in new tabs and take the current tab to another address (`http(s)` only) | medium |
| `panels` | open pages of the plugin itself in isolated tabs | medium |
| `interface.style` | change the look of **the whole** interface, **including hiding or disguising notices and buttons** | **high** |

`interface.style` is **high** on purpose: a CSS can redraw the "Allow" button of a camera request to look like something else (see §6.7). Without the permission, the call is refused **and the person is told**
("[Plugin] tried to use X, which you did not approve"). **[PROPOSAL]:** `network:<host>`, `pages.css:<host>` and `pages.js:<host>` (high), `terminal` (critical).

### 6.4 Isolated execution

A command's code runs in its own invisible page (a `WebContentsView` that never enters the window), with an **in-memory** partition per plugin, in a sandbox, **with no Node**. The main process cancels **every request
that is not `data:`, `blob:` or `devtools:`** (no network at all), denies any page permission, and blocks navigation and new windows. The only bridge is `window.plugin`: `onCommand(fn)`, `message(text)`,
`tabs.active()`, `tabs.open(url)`, `tabs.navigate(url)`. The message **always shows up with the plugin's name in front** (a plugin does not pass itself off as the browser). The context is born on first use and is **destroyed after 60 s idle**.

### 6.5 Install, quarantine, lock, update

1. **Origin:** a folder on the computer (full path) or a git **https** address. Refused: `http`, `ssh`, `git://`, `file:`, `ext::`, user/password in the URL, and any text that starts with `-`.
2. **Git** (the system's; if missing, the error says so): `--depth 1 --no-tags --template=` and `--` before the URL, `GIT_ALLOW_PROTOCOL=https`, `protocol.allow=never`, no terminal prompts, no submodules.
   The `.git` is **never** copied and the **exact commit** is recorded.
3. **Quarantine** in a temporary folder: refuses a symbolic link, a file that is not regular, more than 200 files or 5 MB. Nothing is executed. The quarantine goes away on deciding (or after 10 min).
4. **Review by the person:** command bar > "Install plugin…" > paste > a panel with author, license, origin, commit, files, **each permission with its level** and, in an update, the **diff** (new, changed, removed files and
   **new permissions** highlighted). `ownbrowse --review-plugin <origin>` shows the same as text and **never installs** (an agent can use it to show the plugin it wrote).
5. **Approval:** copies to `plugins/<id>` and writes into `plugins.lock.json` the content hash, the hash of **each file**, the commit and the approved permissions (written through a temporary file and rename).
6. **Tampering:** the hash is checked at every start and at every change in `plugins/`. A file different from the approved one **turns the plugin off** (status "modified": no theme, no commands) until the person reviews the diff and approves again.
7. **Updating** is never automatic: it downloads again from the recorded origin, shows the diff and **asks for approval**. Refusing changes nothing. The old version goes to `plugins/.removed/`.
8. **Removing** moves to `plugins/.removed/` (**nothing is deleted**) and takes it out of the lock.

The `plugins/` folder and `plugins.lock.json` are **the person's** (§5.1): an app update does not touch them (covered by a test).

### 6.6 Discovery, with no server **[PROPOSAL]**

There is no store and no central registry (principle 1). Proposal: a public git repository with a **curated list** (name, link, reviewed hash), queried only if the person turns the option on, and a GitHub topic.
Today, plugins are shared by passing around the repository address.

### 6.7 Honest limits

- **A theme can fool the person.** CSS has no sandbox: a plugin with `interface.style` can hide or disguise any notice in the interface, including a site's permission request. That is why the permission is **high**, comes highlighted in the
  review and **there is no automatic approval** (with the lock on). The mitigation is the review, not the technique. What the technique does prevent: the interface **has no network** (icons arrive ready from the main process), so a CSS **cannot leak** which sites you open.
- **A pinned commit does not prove the code is good.** It proves it is what you reviewed. There is no signing nor third-party review.
- **The system's `git` runs on your computer** to download third-party code. The locks above reduce the risk, but it is a native program: keep it up to date.
- `tabs.control` can open many tabs or take the current tab to a phishing page (you see the address, but the risk is **medium**). There is no rate limit for `message`.
- Plugins are **unaudited** code. One with `pages.js` or `terminal` (future) would be as powerful as installing a program, and the review text must say so.
- **It never ran on Windows nor on Linux** (paths and git's `execFile` went untested there). Old clones of the interface (§5.1) **do not have the review panel**: they install through the `--review-plugin` command + the default interface, or update the clone.

## 7. Importing from other browsers **[TODAY, v0]**

The person chooses where to import from in the command bar ("Import from another browser…"), sees **what was found** and decides what gets in. Nothing is imported without their OK, and **nothing is changed in the other browser**.

| From | What it imports | State |
|---|---|---|
| Chrome, Chromium, Edge, Brave | bookmarks (with the source folder) and the most recent history | TODAY, tested with **synthetic** profiles; **never ran on a real profile** |
| Firefox | bookmarks (with the folder; tags do not repeat) and the most recent history | TODAY, the same synthetic test |
| Arc | every link found in `Arc Data Export.md` or `StorableSidebar.json`, **as bookmarks**, with no spaces nor the pinned/unpinned distinction | TODAY, **tolerant and not verified against a real Arc file** |
| Passwords | **does not import** | decision: they depend on the system keychain; reading another program's keychain is not part of the project |

**How it reads, without touching the origin.** The original file is **never opened by SQLite**: the browser copies the database (and the `-wal`) into its own temporary folder, reads the copy with `PRAGMA query_only` and deletes the copy. Opening the original would create `-wal`/`-shm` next to it and
could lock the source browser. The test checks that the origin folder stays **byte for byte the same** (content and dates), that no new file shows up in it and that no temporary copy is left over. If the file is in use (Windows locks the open Chrome's),
the error says "close the other browser".

**Outside data is untrusted data** (`src/main/importer.js`, tested pure rules): only `http(s)` gets in; `javascript:`, `file:`, `data:` and `chrome://` are discarded; title, URL and folder have a maximum size; at most 5000 items per kind; depth and nesting are limited (a hostile file does not blow the stack);
absurd dates become "unknown"; the review screen shows only **title and domain**, never the whole URL (which may carry a token).

**Merging without losing anything:** what you already have **stays as it is and in the same order**; only an address that does not exist yet gets in. Importing twice does not duplicate (the test checks). The history keeps the **5000 most recent pages**, so imported pages older than that are cut, and the notice counts only what is left.

**How the person asks:** "Import from another browser…" lists the profiles that exist (only the existence of folders, nothing is read), reading a source shows the review (bookmarks, history, sample, warnings) with boxes to choose what to import, and only "Import" writes.
`ownbrowse --import [chrome|firefox|edge|brave|<Arc file>]` **only shows what it would find, never imports**.

**Honest limits:**
- **It was never run against a real profile.** The Chrome and Firefox formats are the ones I know and were reproduced in fixtures; if the real version of either is different, reading fails with a notice and **corrupts nothing**. Whoever can, run `ownbrowse --import chrome` (it only counts) and report.
- The most instructive bug came from a realistic fixture: Chrome stores dates as `13351910400000000` (1.3 × 10¹⁶), **larger than the largest exact JavaScript integer**, and `node:sqlite` refuses to return it as a number. Without the fix (reading as `BigInt`), **every history import from a real Chrome would fail**.
- **Arc:** the official page could not be read (403) and third-party tools disagree about the internal format, which is undocumented and changes between versions. That is why reading is tolerant and brings **all** links, including unpinned tabs. Arc stops working on 2026-12-22 (according to the sources consulted).
- Bookmarks have no nested folders: the source folder becomes a text ("Bookmarks bar / Work"), used in search. Arc's pinned tabs and spaces are not recreated.
- It does not import passwords, extensions, cookies, sessions nor open tabs. Not tested on Windows nor Linux (profile paths and the file in use).

## 8. AI terminal **[TODAY v0]**

> The approval rules of this section and the following ones (review, seal, "changed") apply with the **"Require my approval"** lock on; by default the browser is automatic (§8.0, right below).

A real terminal (pty, `node-pty` + xterm.js) in a tab, in which the person runs **any** program, including an AI CLI. Command bar → **"New terminal…"**.

- **Profiles:** the system shell, Claude Code (if installed), GitHub Copilot CLI on Windows (if found), and those proposed in `terminals.json`. `terminals.json` is in the folder the agent writes to, so it is **only a proposal**: nothing runs until the person sees the **exact command** and approves.
- **Copilot CLI on Windows:** the terminal launches the installed native executable from Ownbrowse’s inherited `PATH`, including the executable behind a supported global npm shim. It uses the CLI’s own GitHub sign-in. The terminal does not use the experimental SDK or require a PAT or a separate API key.
- **The approval is sealed** (HMAC, key outside the config folder) in `terminals-approved.json` in the data folder. Changing the proposed command afterwards requires approving again; editing the approval file invalidates it. The interface opens by the **id** of an approved profile, never by a command.
- **The command is a program, not a shell line** (no quotes, `;`, `|`, `$`…). On macOS/Linux it starts through `$SHELL -l -i -c 'exec "$0" "$@"'` only to inherit the PATH (an app opened from Finder), with the arguments as argv.
- **Only the interface opens a terminal, by the person's action.** Sites and plugins cannot. The xterm page is local, with no network and no links/clipboard through escape sequences; the title the program asks for is not used.
- Limits: 8 open terminals; the tab never sleeps; it does not persist across restarts; closing a live tab asks for native confirmation. On Unix, closing the app awaits PTY exits before closing the window; a stop failure leaves the window open for retry. Closing the owned master uses kernel hangup, not forced termination. A process that ignores or handles hangup may remain alive, and jobs outside the groups notified by the kernel (including detached jobs) are not guaranteed to exit. Windows retains the existing node-pty backend and parameterless kill call, including its existing behavior if stopping fails after the last window closes. The app does not enumerate or signal Windows PIDs itself. No race-free shutdown or descendant cleanup is guaranteed by this change. The wait deadline is for the exit notification and cannot interrupt a synchronous native call.
- On Windows/Linux, with a terminal focused the menu has no Ctrl shortcuts (the terminal needs Ctrl+R/L/D/W); the emergency key still works.
- **Verified:** macOS arm64: selftest, the packaged app (`--probe-pty`) and the real Claude Code, opened by `npm start` and by the packaged app via `open` (launchd's minimal PATH: the login shell found nvm's `claude`; I only confirmed that the pty opened, not the screen of that app). **Windows (ConPTY, prebuild) and Linux (compiles in `npm ci`) were not tested:** CI runs `--probe-pty` on all three.
- **[PROPOSAL]** a `terminal` permission for plugins (critical): not implemented, plugins do not open terminals.

### 8.0 Approval: automatic by default, with a lock that belongs to the person **[TODAY v0]**

Project decision: by default there is **no approval screen** for plugins the person installs, and for boosts and terminals the agent proposes. The gear (Settings) has **"Require my approval"**: when on, everything described below (review, seal, "changed", an edited plugin turns off) applies again.

- **The lock is sealed** (HMAC, key outside the agent's folder) in `userData/security.json`. A missing file = automatic; **an unreadable file or one with a fake seal = lock on** (the safe side). The agent, which writes in the config folder, **cannot** turn it on or off (tested).
- **What automatic mode changes:** an installed plugin takes effect without the review screen (the notice says what was installed); a plugin **edited afterwards** takes effect again by itself; a proposed boost takes effect as soon as `boosts.json` is saved (if it passes the CSS filter), and the person can turn it off; a proposed terminal opens directly from the list.
- **What does NOT change, in both modes:** the agent **never installs, approves nor opens a terminal**: installing and opening are the person's actions. The boosts' CSS filter, the validation of terminal commands (a program, not a shell line), the isolation of plugins (no network) and the notice at the first request to the agent remain.
- **Accepted risk:** in automatic mode, something written by the agent or by someone else takes effect without being read (a boost can hide parts of a site; an edited plugin gets the new content). The gear screen says so in full. A plugin still has no network and no access to files.

### 8.1 Phase 6 extras **[TODAY v0]**

- **Boosts (CSS per site).** The agent proposes in `boosts.json` (`{ name, sites, css }`); with the lock on it only takes effect after you read the exact CSS and turn it on. The approval is **sealed** (HMAC, key outside the agent's folder) in `boosts-approved.json` and holds for **that CSS and those sites**: changing any part asks for review again. **CSS only**, no JavaScript; refused are `@import`, `url()` that is not a `data:` image, `image-set`, `@font-face`, backslash and HTML (CSS reads attributes and sends data through `url()`, with no JS). `*.domain` matches subdomains, not the domain itself. **Known limit:** approved CSS can still hide or disguise parts of the site itself (a notice, a button), which is why the review screen shows the whole CSS and says so.
- **Page basics.** `src/main/pageux.js` (pure rules) and `pageuxhost.js` (wiring). Right-click menu: a native `Menu` built from the `context-menu` params for page tabs only (link, image, selection, editable with spelling suggestions, page); addresses that come from the page are re-checked with `isAllowed`, "Save image as" goes through the session's normal download path. Zoom (`zoom-in/out/reset`, steps 25%-500%) is kept per **origin** in `userData/zoom.json` (versioned, cleaned on read, max 500 origins) and re-applied on navigation. `print-page` calls `webContents.print()`. Closed loose page tabs go on a stack of 25 (never `about:blank`, private or internal tabs; not persisted) for `reopen-tab`. **Restore tabs:** `state.json` v2 stores the open unpinned page tabs per space (`{url, title, active}`, http/https only, 200 in total, `cleanState`); they come back **asleep**, only the active one of the active space wakes. `settings.restore_tabs: false` stops writing and reading them. Limits: no back/forward history across restarts, no scroll position, not tested on Windows/Linux.
- **Tab archive.** `settings.archive_after_hours` (default **0 = off**): loose tabs idle for that long leave the bar and go to `userData/archive.json`; "Archived tabs…" reopens them. It never archives the active, pinned, terminal, split, loading or sound-playing ones; it writes before closing; nothing is deleted. Loose tabs do not survive an app restart, so the archive only keeps what left **during** a session.
- **Notes.** One `.md` per note in `userData/notes/` (**private: outside the folder the AI agent edits**), created from the command bar ("Notes…": type and Enter). Text always shown as text; names only the ones the browser generates; deleting **moves** to `notes/.removed/`. No editor: to change a note, edit the file.
- **Plugin panels.** The `panels` permission (medium) and `panels: [{ id, title, file.html }]` in the manifest: a page **of the plugin itself** in an isolated tab, **with no network** (only the plugin folder's files and `data:`), **with no browser bridge**, no permissions; the plugin's name always comes in front of the title; it never sleeps; it closes by itself if the plugin is turned off, modified or removed. The HTML goes into the lock's hash like any file. **Known limit:** a panel's text can imitate parts of a site, which is why the permission is "medium" and the tab shows the plugin in front.
- **Passwords.** `src/main/passwords.js` (pure rules, unit-tested) and `passwordshost.js`. The only browser code next to a site is `src/preload/page-preload.js`: it runs in the isolated world, **exposes nothing to the page**, reports a submitted login form (exactly one visible password field) and whether one is on screen, and fills only on a `pw-fill` message from main. Main computes the origin from the sending frame (https, or http on localhost/127.0.0.1; top frame only; exact scheme+host+port, no subdomain matching) and shows a bar in the sidebar (Save / Not now / Never for this site; Update when the username exists with another password; "Fill saved login" when the origin has entries). Filling happens only after a click in the interface, never automatically, and the password is never sent to a page before it. The manager (command bar "Passwords…", the gear, action `passwords`) lists site + username; the password leaves main only for Show (confirm click, plus Touch ID on macOS when available) and Copy (main writes the clipboard and clears it after 30 s if unchanged). Delete asks for a second click and then deletes for good (no trash). Export is a plain-text CSV (warning shown); import takes Chrome/Firefox/generic CSV columns, previews counts and skips duplicates (same origin + username). `settings.password_manager: false` turns capture and fill off. Without a keychain (`isEncryptionAvailable()` false) nothing is saved and the person is told why; it never falls back to plain text. **Limits:** the preload is not injected into iframes (a login inside an iframe is neither captured nor filled); no sync, no import from another browser's live profile, no passkeys; private spaces (spec 004) must call into `enabled()` to never save, which is not wired yet because they do not exist on this branch; under `--test` the keychain is replaced by a test-only double (so the real `safeStorage` path is not covered by the selftest).
- **Does not exist yet:** boosts with JavaScript (they would need `pages.js:<host>`), fixed side panels next to the page, a notes editor, and tests of all this on Windows and Linux.
- **Passwords: manager review (hardening).** Showing, copying or exporting a saved password needs Touch ID on macOS or a **native system dialog** elsewhere, because the interface may be a copy the AI agent edited and could call those commands itself. On Linux, Electron's "basic_text" backend (no keyring) is treated as unavailable: a public key is not protection. Known limit: a hostile edited interface can still read what the person confirms, and can write it into a place the agent can read (for example a note): keep the interface default, or review `interface/` edits.
- **Which AI program.** `AGENTS` in `src/main/agent.js`: Claude Code (verified for real), Codex (`exec -C <config> -s workspace-write --skip-git-repo-check --ephemeral -`: sandbox that writes only inside the folder) and Gemini CLI (`--approval-mode auto_edit`: only edits auto-approved), all with the prompt on stdin. Codex and Gemini are **experimental**: the flags come from their official docs and were only exercised against stand-in scripts (arguments, stdin, per-program sealed approval), never against the real programs; the approval screen says so and shows the exact command. `settings.agent` (`auto` | `claude` | `codex` | `gemini`) picks one; each program has its own approval and switching asks again. Copilot CLI is explicit only (`copilot`), never picked by `auto`, and on Windows resolves only a native executable, including the installed binary behind a supported npm shim.
- **The agent can ask and can ask for a clone.** Claude Code runs headless (`-p`, no Bash), so it cannot talk or run `--clone-interface`. The prompt gives it two signals, on the LAST line of its reply and only honored when nothing was changed: `QUESTION: <text>` (the interface shows a box with a text field; the answer comes back as a follow-up, passed as DATA in the next prompt, max 5, cleaned) and `NEEDS_CLONE: <why>` (the box asks the person; on yes the host clones `interface/` right after taking the snapshot, so Undo takes the copy away, and asks again). Interface reloads wait while a box is open or the agent runs. Tested with a fake agent outside the suite (flow) and unit tests (parsing).
- **Factory version.** A switch in the gear (`factory` in `ui.json`, outside the folder the agent edits, so it cannot flip it) pauses everything the person customized: `read()` takes settings/keys/style from `defaults/`, the interface copy, logo/icon and plugin styles are ignored. Nothing is deleted or edited; turning it off brings it all back. It applies live and Cancel reverts. Plugin commands, boosts and terminals are NOT paused.
- **Dark theme on sites.** `settings.theme` sets `prefers-color-scheme` for every page (`nativeTheme.themeSource`), but some sites (Google) choose the theme on the server from the `Sec-CH-Prefers-Color-Scheme` request header, which Electron does not send. Ownbrowse sends it on page navigations (main frame and frames) to https origins and localhost, with the chosen or system theme, never on subresources. It carries the same bit a page can already read with `matchMedia`. Tested with a local server and verified by eye on google.com. Sites that decide by cookie or account setting still follow their own choice.
- **Blur behind the command bar.** The page is a native view, so HTML cannot blur it: on opening the bar, main takes a picture of the page (`pageSnapshot`, JPEG 640px, 350 ms limit) and the interface paints it blurred in `#content::before` (`--page-shot`); if the picture fails the area is plain dark.
- **No white flash.** The area where the page sits (`#content`) uses `--page-bg` (dark in the dark theme), so opening the command bar, which hides the page view, no longer shows a white card. A page view is painted with the theme color (`#14141a` dark, white light; `paint()` in `src/main/main.js`) from the moment it is created, and every open tab follows a theme change, so a dark theme does not flash white before the site paints. The selftest checks the color given to each view; **the pixels themselves were not verified** (they need a screen capture, which the test environment does not allow). A site that paints its own white background still shows it.
- **Welcome page.** A built-in tab (`kind: "home"`, `src/main/welcome.js`) shown on the very first launch (`userData/welcome-seen`) and from the command bar ("How to use Ownbrowse…", action `welcome`). It is one self-contained HTML string built in the main process (texts through `tr()`, shortcuts from the person's `keys.json`, their real folders), loaded as a `data:` page in an isolated in-memory session: no network, no file access, no Node. Its only bridge (`src/preload/welcome-preload.js`) is `welcome.run(action)`; the main process accepts it only from that tab and only for the fixed list `WELCOME.ACTIONS`. It reloads when the language changes. It never sleeps and is not archived.
- **Library pages.** Bookmarks, history and downloads are built-in tabs (`kind: "library"`, `library: "bookmarks|history|downloads"`, one per type, a second action focuses it; keys Cmd/Ctrl+Shift+O, Cmd/Ctrl+Y, Cmd/Ctrl+Shift+J). `src/main/internalpages.js` is the small host they share with the welcome page (isolated in-memory session that serves only `data:`, no permissions, no navigation; one `ipcMain.handle` bridge) and `src/main/librarypages.js` builds the HTML. The page draws from data it asks for with `library.call(verb, args)`; main accepts the call only from that page's own tab, only for a verb in `LIBRARY.VERBS[page]`, and validates every argument (bookmarks are named by their address, which must already be bookmarked; downloads by the id the app gave them; never a file path). `bookmarks.json` is v2: `{ folders: [{ id, name, parent }], items: [{ url, title, t, folder? }] }` (a v1 file or an import with path texts is migrated by `fromPaths`); a cycle or more than 8 levels is refused, deleting a folder moves its content up one level, the star files new bookmarks in "Unsorted". History can delete one entry or a local day (the file is rewritten). Downloads can be opened, shown in the folder or removed from the list (the file is never deleted); programs and scripts (`runnable`) can only be shown, never opened from the page. Limits: "open in the current tab" means the page tab used last in the space; no drag and drop (use "Move to…"); the downloads list keeps its existing cap of 20.
- **Personalization:** colors, SVG and GIF via `data:` and CSS animations work in `style.css`; a local image file works only in a clone with the CSP edited (§5.1).
- **Logo and icon.** The default logo is a seal (`assets/logo.svg`; the app icon is `assets/icon.svg`, rendered to `build/icon.png` for the installers). The person swaps them by copying a file into the config folder: `logo.svg`/`logo.png` (sidebar) and `icon.png` (Dock on macOS, window on Windows/Linux). The main process validates the bytes (`src/main/branding.js`: a real PNG, or a plain SVG with no script, DTD or external reference, size limits) and hands the logo to the interface as a `data:` URL, so the interface still has no file access nor network. A bad file is ignored. `show_logo: false` hides it. **Not covered:** the installer's icon (Finder, shortcuts), and the Dock/window icon swap was not verified by eye on Windows or Linux.
- **Favorites in the built-in sidebar.** The labeled section starts expanded in the expanded side layout, between pinned and open tabs, and can be collapsed. It projects the global bookmark tree, not the tabs feed. Siblings in the sidebar share a mixed order stored as optional `order` ranks on v2 bookmark and folder records. Unranked siblings keep their previous folders-first order after ranked entries. The library keeps its own presentation. Dragging or using the keyboard-accessible move controls uses the same atomic write and refreshes both views. Folder disclosure keeps its open/closed outline and folders created by an import carry an optional provenance marker. Sidebar edits rename folders or save a title and an optional allowlisted icon for a link, through the same atomic v2 write. Links without a useful title show the hostname. For visible bookmarks the built-in shell can ask for an icon already cached locally, including a cache reference recorded on a non-private visit. Cache misses use a monogram, with no request to the site. Only the built-in shell's main frame can use these sidebar bridges. Clones keep their library shortcut.
- **Private space and spellcheck.** `src/main/private.js`: a space with `private: true` (command bar "private", Cmd/Ctrl+Alt+N) uses the in-memory partition `private-<id>` and is filtered out of `state.json` (also by `cleanState`); no history, no site icon cache, no remembered permission, no archive. Closing it (badge in the footer) closes its tabs and clears the session storage and cache. Downloads still land in Downloads (warned once); bookmarks are explicit and global, so they stay. Limits: the password manager (spec 001) must call `isPrivateSpace`; one private space can hold several tabs but ids never repeat. `src/main/spellcheck.js` turns on the Chromium spellchecker on every page session (`settings.spellcheck`, interface language plus `en-US`, only dictionaries that exist); `suggestions(params)` is there for the page context menu (spec 002).

## 9. Performance and lightness

**[TODAY]** Measured on macOS (Electron 45):

| Metric | Value |
|---|---|
| Installed | 252 MB (the engine is almost all of it; the app's code is about 6 MB) |
| `.dmg` installer | 113 MB |
| Memory, 6 tabs | 978 MB, and **509 MB with 5 sleeping (48% less)** |

Memory is the sum of what Electron reports per process and counts shared memory more than once: **good for comparing, not as an absolute value**.
The only big memory lever is **sleeping idle tabs** (`sleep_after_min`, default 30): the tab is destroyed and only the address and the title stay; on waking it reloads the page
(its back/forward history is lost). An active tab, one with sound or one that is loading never sleeps; a pinned tab is born sleeping.

**Budget (contribution rule):** `npm run measure -- --limit-mb N` fails CI if a tab goes over the limit. Plugins load on demand and have their own budget (§6.4).
The installer only shrinks by switching engines (Tauri), which loses consistency between systems: it is not a plan, it is plan B.

## 10. Platforms and distribution

- **[TODAY]** On Windows and Linux the title bar is the native one by default; `title_bar: "custom"` (optional) puts the window buttons over the interface, and **only the layout was tested, simulated on the Mac**.
- **[TODAY]** The macOS bundle declares HTTP and HTTPS handling. The user chooses the default browser in macOS System Settings. Ownbrowse never changes that preference. A native link opens a new tab in the existing window, using the current regular space or the first regular space if a private space is active. Invalid links are ignored. Bundle metadata needs a full installer, so this change ships with `ownbrowse.codeUpdate: false`.
- **[TODAY, but not yet run on GitHub]** `.github/workflows/ci.yml` runs `npm test`, the selftest (on Linux with a virtual screen and `--no-sandbox`), the terminal proof (`--probe-pty`), the weight measurement (informational) and `npm run check` over `defaults/`, on
  macOS, Windows and Linux. The YAML was validated and the selftest runs with `--no-sandbox` on macOS, but it **never ran on Windows nor on Linux**: the first CI will show what breaks, and that is expected.
- **[TODAY, partial]** `electron-builder` packages for the three systems (I tested the three app folders locally and ran the **packaged** macOS app: `--clone-interface` and `--check` work from the `asar`).
  The `.dmg` is 113 MB. **Not tested:** building `.exe`, `AppImage` and `.deb` (only the app folder, on the Mac), nor installing and opening on Windows and Linux. The `author` in `package.json` is the maintainer (name, e-mail and GitHub page) and the `.deb` maintainer is the GitHub `noreply` address, so no personal e-mail goes into the package metadata.
- **[TODAY]** `.github/workflows/release.yml`: when a `vX.Y.Z` tag is published, builds the installers on the three systems, generates `SHA256SUMS.txt` and creates the Release. **No code signing.**
- **[PROPOSAL]** `brew install --cask`, `winget` and an install script with checksum verification: they depend on a published Release existing.
- **Code signing** costs money (an Apple developer account; a certificate on Windows). Without it, macOS and Windows show an untrusted-app warning. Pending decision: launch without signing, warning about it, or fund the signing.
- **Update check (on by default, notify only).** `settings.check_updates` (default **true**, a decision of the maintainer; it does nothing while there is no repository) or "Check now" in the gear / "Check for updates…" in the command bar asks `api.github.com` for the latest release of the repository named in `package.json` (`ownbrowse.updateRepo`), using its own in-memory session (no cookies; the interface's session has no network on purpose). It sees only the IP address. It compares versions, accepts only a release page inside that repository on github.com, announces it in the command bar and opens the page when the person chooses. The check itself does not download an installer or apply an update. Automatic installation stays out of scope.

### 10.0 Code-only updates **[TODAY, v2 bridge]**

The bridge ships through a full installer with `ownbrowse.codeUpdate: false`. The flag controls publication, not whether an installed bridge recognizes a compatible future pack. Never publish the old v1 asset names or aliases. Legacy clients see only the full-installer route.

The immutable boot loader checks the v2 runtime contract against the installed bundle. It includes the running Electron version, module ABI, platform and architecture, and a build-time fingerprint of the locked dependencies and the packaging recipe, including unpack rules and the bundled boot and runtime entry points. The active overlay cannot supply its own reference contract. PTY loads from the bundle, and the Copilot provider imports the SDK through a bundle-anchored ESM entry point.

A future release may carry `ownbrowse-code-v2-<target>.json` and `ownbrowse-code-v2-<version>-<target>.tar.gz`. Inspect and install check the manifest and the pack entry against the same tag's `SHA256SUMS.txt` and require an exact contract match. Only a click starts the pack download. The installer also checks the received length and checksum, extracts plain files to staging with the 30 MiB compressed, 60 MiB extracted and 2,000 file caps, then renames and atomically switches the pointer. The pack contains application source (not `src/boot.js`), defaults, assets, locales, examples, package metadata and three static xterm files. It does not carry native modules.

Boot rechecks the contract and required files before loading the overlay. An incompatible, incomplete or failed boot falls back to the previous compatible overlay or to the bundle. Deleting `userData/code` returns to the bundle. The checksums rely on TLS and control of the GitHub release, not a publisher signature.

CI runs packaged overlay smoke on each supported OS, including PTY and offline Copilot FFI with no model or token. Release packaging repeats this gate before producing any v2 assets when publication is eventually enabled. For local generation, export the installed app's JSON using `--runtime-contract`, then run `node scripts/pack-code.js <runtime-contract.json> <output-directory>` against matching source.

**Full installers.** When the release needs new binaries, an update action or interface IPC requests a native confirmation in the main process. Neither the checksum nor the installer is transferred before consent. Repeated requests while the dialog or update is active are refused. Interface API 1 clones fall back to the bundled API 2 interface with a notice, leaving the clone untouched. The main process selects the exact asset for the running platform and architecture and streams it into a private temporary directory, with a 512 MiB cap and a timeout. It checks the asset against `SHA256SUMS.txt` from the same release before offering to open the DMG or NSIS installer, or reveal the AppImage or .deb on Linux with manual installation instructions (never executing either file). The OS handoff is explicit, and does not uninstall Ownbrowse or write to the browser profile. Unavailable assets leave the release page as an explicit alternative. The checksum verifies integrity, not a publisher signature.

### 10.1 Site compatibility **[TODAY v0]**

Sites such as Google refuse sign-in or degrade the page for browsers that look embedded, so every page session gets a Chrome-shaped user agent built from the real Chromium version (`src/main/compat.js`: no `Electron/`, no app token) and navigations carry matching `Sec-CH-UA`, `Sec-CH-UA-Mobile` and `Sec-CH-UA-Platform` ("Chromium" and "Google Chrome", same major). `settings.user_agent` (printable ASCII, 20 to 300 chars) overrides it; with an override no client hints are sent, since they would contradict it; it applies to tabs opened afterwards. **Limits:** `navigator.userAgentData.brands` inside the page is still Electron's own list (Chromium plus a GREASE brand, no "Google Chrome"; no "Electron"), so it differs from the header; a real Google sign-in was **not** verified (it needs a real account and network). A local PDF opens with Chromium's built-in viewer (selftest, synthetic PDF). `getUserMedia` reaches the permission request (selftest); the macOS usage strings are in `package.json` `mac.extendInfo`; actual camera or microphone capture and the packaged-build prompt were **not** verified (no hardware, no packaged build).

Researched, no code: **DRM/Widevine** is not in stock Electron (it needs a vendor fork with a CDM license), so Netflix-style streaming will not play. **WebAuthn/passkeys**: not verified in this build; security keys and the platform authenticator on macOS may need entitlements and a signed app, so treat them as unsupported until tested. **Safe Browsing** is absent: there is no phishing or malware page warning.

## 11. Known risks

| Risk | Detail | Mitigation |
|---|---|---|
| **Electron is not a general-purpose browser** | Google login often refuses embedded browsers; DRM (Netflix, Spotify) needs a special Electron build; Chrome extensions only in part | accepted for the niche; evaluate a Chromium or Firefox fork if it becomes a real blocker |
| **Chromium security** | every Chromium fix needs a new release from us | follow Electron versions; a lean release process |
| **Malicious plugins** | the project's biggest risk | §6: isolation, permissions, commit pinning, no automatic update |
| **Native pty** | a native module per system, hard to maintain | prototype on the three systems before promising |
| **Copying Arc** | only the feel and the flow, never the name, logo or icons | review the visual identity before a public version |
| **Dependence on one maintainer** | a one-person project | governance and documentation early (§12) |
| **Automatic approval (default)** | something written by an agent or a stranger takes effect unread | §8.0: the lock in the gear; the agent never installs nor opens a terminal; plugins have no network |

## 12. Community and contributing **[PROPOSAL]**

- **License: MIT** (decided). Anyone can use, change and even close a derivative; the point is a low barrier for contributors and plugin authors. `LICENSE` is in the repository.
- Minimum package to contribute: `CONTRIBUTING.md` and `SECURITY.md` (both exist), a plugin template (a mold repository: `examples/plugins/` for now), `docs/decisions/` with short decision records (one file per decision), and the CI from section 10.
- **Review rule:** every change that adds an IPC command, a permission or an action needs a test and a note in `docs/decisions/`.
- Plugins belong to whoever creates them, in their own repositories: the project only keeps the contract (`api`), the mold repository and the optional curated list.
- **Language:** the code, comments, identifiers, file formats and docs are in English; the interface starts in English and translations are welcome.

## 13. Roadmap

| Phase | Deliverable | Done when |
|---|---|---|
| **0. Prototype** | **[TODAY]** tabs, spaces, favorites, command bar, sleeping tabs, agent guide, `--check`, emergency | selftest and logic tests passing, on macOS only |
| **1. Daily use** | **[TODAY]** local history, bookmarks, downloads, find in page, split view, light theme, reordering tabs by dragging, permissions prompt, a version in `state.json`, a session per space | you can work a whole day in it (**not yet verified in real use**; a video call with a real camera was not tested) |
| **2. Multi-platform quality** | **[TODAY, still to run on the other systems]** user layers and a cloneable interface (the premise), an optional custom title bar, CI and release written, packaging validated on the Mac. **Missing:** running CI and fixing what breaks on Windows and Linux, testing the title bar and the installers there, `brew`/`winget`/script | the whole selftest passes on Windows and Linux **in CI** |
| **3. Plugins v0** | **[TODAY]** manifest, install by folder or git with quarantine and lock, review, permissions, isolated themes and commands, tampering turns off, update and remove, `--review-plugin`, an interface with no network. **Missing:** testing on Windows and Linux, a curated list | a third-party plugin installed, reviewed and removed without touching the browser (**verified on the Mac, with example plugins; no real third-party plugin was used**) |
| **4. Import** | **[TODAY]** Chromium, Firefox and Arc (tolerant), with review, a safe copy, a hostile-data filter, a lossless merge and a read-only `--import`. **Missing:** running on a **real profile** (none was read by a test), Windows and Linux, and confirming Arc's real format | importing a real profile with no loss and without touching the origin (**proven on synthetic fixtures; not on a real profile**) |
| **5. AI terminal** | **[TODAY v0]** pty (node-pty + xterm), approved and sealed profiles only, a terminal tab, the real Claude Code verified on the Mac. **Missing:** Windows and Linux (CI runs `--probe-pty`), the `terminal` permission for plugins | the terminal opens and runs a program on the three systems (**proven only on macOS**) |
| **6. Extras** | **[TODAY v0]** CSS-only boosts, the tab archive (opt-in), private notes and plugin panels (an isolated tab, no network). **Missing:** boosts with JavaScript, side panels, a notes editor, Windows and Linux | each extra goes through the same review and approval model (**verified only on macOS, with local pages**) |

## 14. Open decisions

| # | Decision | Options | Recommendation |
|---|---|---|---|
| 1 | Technical base | Electron · Chromium fork · Firefox fork · Tauri | Electron for now; reassess in phase 2 |
| 2 | License | MIT/Apache · GPL | **resolved: MIT** |
| 3 | Name | **resolved: Ownbrowse** ("browse what is yours") | a web search found no product, company or mark with that name; it was NOT checked in a trademark registry (USPTO/INPI): do that before a public release. "Owlbrowse" was dropped: two products called "Owl Browser" already exist |
| 4 | Plugin installation | the system's git · a download by the browser | **resolved in v0:** the system's git (or a local folder), with the locks of §6.5; without git, the error says so. Reassess a browser download if git is missing for non-technical people |
| 5 | Plugin registry | none · a curated git list | a curated list, optional and off by default |
| 6 | Code signing | launch unsigned · fund it | **resolved: launch unsigned**, warning about it in the README; revisit if the project grows |
| 7 | Language of the guide and the docs | PT-BR · EN · both | **resolved:** code, docs and the agent guide in English; the interface in English with a pt-BR translation (`settings.language`, `locales/pt-BR.json`) |

## 15. How to confirm what is said here

- `npm test`: pure logic, validators, the guide and the consistency of the defaults with the validator.
- `npm run selftest`: uses the real interface (clicks, types, pins, creates a space, downloads a file from a local server, finds in page, splits the screen, drags tabs, bookmarks pages, answers permission requests, switches the theme, breaks the config on purpose, checks the guide, `--check` and the emergency): about 200 checks, including the simulation of an update, the cloned interface, the full plugin cycle, the import (synthetic Chrome and Firefox profiles, a corrupted database, hostile data, an intact origin, importing twice), the terminal, boosts, the archive, notes, panels and both approval modes.
- `npm run measure`: disk, memory and the effect of sleeping tabs.
- `npm run check`: validates the user's config without opening a window.

- **macOS ad hoc signature (0.2.2).** The stock Electron binary carries a signature that no longer matches the renamed, modified bundle; on Apple silicon the system then says "damaged and can't be opened" with no way around it in Settings. `scripts/adhoc-sign.js` (electron-builder `afterPack`) signs the whole bundle ad hoc (`codesign --force --deep --sign -`, free, no certificate) and fails the build if `codesign --verify` does not pass. The result is the normal "unidentified developer" prompt. Verified locally with `codesign --verify` and the packaged binary; **not** verified through a real download from a browser on a clean Mac other than the maintainer's report.
