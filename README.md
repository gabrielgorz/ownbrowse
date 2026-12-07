# Ownbrowse

The default application on `main` runs on **Rust + CEF** (Chromium). It does not open the existing Electron profile or replace the installed Electron release. On the supported targets, run `npm start` with Node, Python, Rust and the platform build tools available. The [Rust + CEF documentation](experiments/rust-cef/README.md) describes the current features, limitations and optional imports. Builds for macOS ARM64, Windows x64 and Linux x64 are produced by the [Rust + CEF Actions workflow](https://github.com/gabrielgorz/ownbrowse/actions/workflows/experimental-rust-cef.yml).

## Legacy Electron release

A browser on **Electron** (Chromium) for macOS, Windows and Linux, whose interface is made of files that an AI agent edits: style, layout and keys.

**Website and downloads:** https://gabrielgorz.github.io/ownbrowse/ · [Releases](https://github.com/gabrielgorz/ownbrowse/releases) (installers are not signed yet)

```
npm install
npm run start:electron # opens the legacy development browser on main
npm test           # URL logic and config validation
npm run measure    # measures disk and memory (1 tab, 6 tabs, 6 with 5 sleeping) and checks that a sleeping tab wakes up; `-- --limit-mb 600` blocks regressions in CI
npm run package    # app without an installer, in dist/ (only the pt-BR and en-US languages)
npm run installer  # builds the installer for the system you are on (dmg on Mac; exe on Windows; AppImage/deb on Linux)
npm run clone-interface # copies the interface to ~/.config/ownbrowse/interface (yours, never updated)
npm run review-plugin -- <folder or git https> # shows the review of a plugin, without installing
npm run import -- [chrome|firefox|edge|brave|file] # shows what it would import, importing nothing
npm run selftest   # opens, navigates, swaps style/layout, breaks the config on purpose, takes a screenshot and checks
```

## What it has
An interface inspired by Arc (without its name, logo or icons): a sidebar with the current address, **favorites** (pinned tabs, in a grid),
tabs with the site's icon, colored **spaces** (each with its own tabs; the background takes the space's color), the page as a rounded card and a **command bar**
(`Cmd/Ctrl+T` new tab, `Cmd/Ctrl+L` go to: searches tabs, opens addresses, creates a space with "space Name", and runs commands). `Cmd/Ctrl+D` pins the tab.
Spaces, pinned tabs and open tabs persist between launches (`state.json` in the app's data folder; open tabs come back asleep, `"restore_tabs": false` turns that off). Right-click menu, zoom (`Cmd/Ctrl` `+` `-` `0`, remembered per site), print (`Cmd/Ctrl+P`) and reopen closed tab (`Cmd/Ctrl+Shift+T`). Also: search, back/forward/reload, the classic `"top"` layout,
theming by CSS, configurable keys, automatic interface reload, a red strip when a config file is invalid.

Daily use: local **history** (shows up in the command bar; "Clear the history" wipes it), **downloads** with a panel and a sanitized file name, **find in page** (`Cmd/Ctrl+F`),
**split view** (`Cmd/Ctrl+Shift+D`), a dark, light or system **theme** (`"theme"` in `settings.json`, also applies to sites), a **separate session per space** (each space has its own logins)
and site permissions asked of you (what is not asked is denied). **Bookmarks** (a star next to the address, `Cmd/Ctrl+Alt+D`; they show up in the command bar), **reordering tabs by dragging** (dropping among the favorites pins; dropping in the list unpins) and a **permissions prompt** in the sidebar (camera, microphone, location, notifications: allow, deny or remember per site; "Revoke" in the command bar).
**New in 0.2:** a **password manager** (save, fill and manage logins, encrypted with the system keychain, never in plain text), a **right-click menu**, **zoom** per site, **printing**, **reopen closed tab** (`Cmd/Ctrl+Shift+T`), **open tabs restored** after a restart, pages for **bookmarks (with folders), history and downloads**, a **private space** (nothing saved) and **spellcheck**, plus a Chrome-shaped user agent for better site compatibility.

On macOS the window has no title bar (the three buttons sit over the sidebar). On Windows/Linux the native bar is used: the custom one has not been tested there yet.

## Install (the installers are not signed)
Signing costs money every year, so the installers are **not signed**: your system will warn you the first time. That is expected. Download from the [Releases](https://github.com/gabrielgorz/ownbrowse/releases) page and, if you want, check the file first (below).

- **macOS** (`.dmg`, Apple silicon): open the dmg and drag Ownbrowse to Applications. The first launch is blocked ("Apple cannot check it"). Open **System Settings > Privacy & Security**, scroll down and press **Open Anyway** next to Ownbrowse, then confirm. Or, in a terminal: `xattr -dr com.apple.quarantine /Applications/Ownbrowse.app`.
  **If macOS says "Ownbrowse is damaged and can't be opened"** (builds before 0.2.2 had a broken signature and the system gives no button for it), run `xattr -cr /Applications/Ownbrowse.app` in a terminal and open it again. From 0.2.2 on the app carries a valid ad hoc signature and you get the normal "unidentified developer" prompt above.
- **Windows** (`.exe`): when SmartScreen says "Windows protected your PC", press **More info**, then **Run anyway**.
- **Linux**: AppImage: `chmod +x Ownbrowse-*.AppImage && ./Ownbrowse-*.AppImage`. Debian/Ubuntu: `sudo apt install ./Ownbrowse-*.deb`.

**Check the download** against `SHA256SUMS.txt` from the same release: macOS/Linux `shasum -a 256 -c SHA256SUMS.txt` (it reports the files you have), Windows PowerShell `Get-FileHash .\Ownbrowse-*.exe -Algorithm SHA256` and compare the hash by eye.

These steps follow each system's documented behavior; the macOS ones were not tried on every macOS version, and Windows and Linux installs have not been tried on a real machine by the maintainer yet. If one fails for you, please open an issue with your system version.

## Repository layout
```
src/main      the program (main.js + one *host.js per feature; the plain *.js files are pure rules, covered by tests)
src/preload   the few scripts that run before a page, the terminal, a plugin panel and the welcome page
src/shell     the browser interface (no network)        src/terminal   the terminal page
defaults/     the factory configuration                 examples/      plugin templates
assets/ build/ locales/   logo and icons, installer icon, translations
test/         pure-logic tests (the full selftest lives in src/main/main.js)
docs/         architecture, decisions, specs, agent guides    site/    the project web page
```

## Lightness (measured on macOS, Electron 45)
250 MB installed (almost all of it is Chromium); a 113 MB .dmg installer. Memory with 6 tabs: 942 MB; with 5 sleeping: 460 MB (-51%). Dropping languages saved only 3 MB on the Mac (the weight is the engine). The app's own code is ~6 MB. Sleeping tabs is the only big memory lever.

## What it does NOT have
Extensions (a decision), profiles, sync, DRM video (Netflix and similar: stock Electron has no Widevine), and passkeys are not confirmed. Updates are manual: there is a check, on by default, that only tells you a new version exists (turn it off with `"check_updates": false`). When a future release has a v2 code pack matching the installed runtime, "Update now (code only)" downloads just the code (under 1 MB, checksums verified, never silent), asks you to restart, and goes back to the previous code by itself if the new one does not start; changes to the runtime still need the full installer. The v2 bridge itself ships only as a full installer. Real Google sign-in and Windows/Linux day-to-day use are **not verified** yet.

## Windows
No Mac-specific code. **It has not run on Windows yet**: it was developed and tested on macOS. To package an `.exe`, use
`electron-builder` (`npx electron-builder --win`).

## Configuration and the agent
The user's configuration lives in `~/.config/ownbrowse` (`settings.json`, `keys.json`, `style.css`), seeded from `defaults/`. At every start the browser writes there
the **agent guide** (`AGENTS.md`, `CLAUDE.md`, `schema/`, `reference/`), generated from what the code accepts, so it is never out of date. `npm run check` checks the
config without opening a window; `Control+Alt+Shift+Escape` restores the default.

## Everything is yours, and no update undoes it
The browser is made for the person (or their AI) to change whatever they want: `style.css`, `settings.json` and `keys.json` in `~/.config/ownbrowse`, and, to change the **structure**,
`ownbrowse --clone-interface` (`npm run clone-interface`), which copies the interface into `interface/`. What you create or clone is **never deleted, overwritten or updated**: new
settings fields take the default without touching your file, new shortcuts are only listed, and if a version changes the interface API the browser uses the default one, warns, and **keeps your clone intact**.
Preferences for the AI go in `my-instructions.md`. Details in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), section 5.1.

## Asking for a change through the "+"
In the browser, open the **"+"** (or `Cmd/Ctrl+T`) and **type what you want different**: **"Ask the agent"** shows up (or `Cmd/Ctrl+Enter` to ask directly). The selected agent helps change the files that customize your interface. Claude Code is the tested CLI integration; Codex and Gemini CLI are experimental.
The first time you **approve the exact command**. Before each request the browser **takes a snapshot**, then shows **what changed file by file** and lets you **Undo** (nothing is deleted). Tool limits depend on the selected CLI. Plugins it creates **only come in after your review**.
**GitHub Copilot CLI (experimental):** install and sign in to the CLI, select it in **Settings → AI agent**, then use **Ask the agent** in the **+** palette. Ownbrowse does not ask for a token. Copilot uses the same approval, snapshot, change list and Undo as the other agents. It sends the prompt and any configuration it reads to the model service. The CLI's file-tool and path rules are not OS isolation. An authenticated run has not been verified. The Windows Copilot terminal shortcut is still available.

The removal of the old Copilot token and preview bridge bumps the interface API to 3. Existing interface clones are preserved, but the built-in interface loads until the clone is migrated.

**It already ran for real with Claude Code in a macOS session** (style requests, cancelling, **Undo** and creating a plugin that you review and install); the selftest uses a test agent. Not yet exercised with the real Claude Code: using an installed plugin's command, and a request the agent refuses for lack of capability. Limits in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), section 5.2.

## Plugins (v0: themes and commands)
A plugin is a folder (or an `https` git repository) with a `plugin.json`. Install it from the command bar: **"Install plugin…"**, paste the address or the path, and read the review (permissions with level, exact commit, files).
**Nothing is installed without your "Install"** (the agent never installs). With the approval lock on in the gear, updating shows what changed and asks for approval again, and **editing a plugin after it was approved turns it off** until you review; in the default (automatic) mode this takes effect directly. Removing moves it to `plugins/.removed/`.
A command's code runs isolated: **no network, no files, no Node**. `ownbrowse --review-plugin <origin>` shows the review without installing. Templates in `examples/plugins/`. Limits and risks in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), section 6: in particular, **a theme (`interface.style`) can disguise interface notices**, which is why the permission is "high".

## Importing from another browser
Command bar → **"Import from another browser…"**: Chrome, Edge, Brave, Firefox and (tolerant) Arc. The browser reads **a copy** (the original is never opened or changed), shows how many bookmarks and history pages it found, and **only imports what you check**.
What you already have is **never deleted or reordered**, and importing twice does not duplicate. Passwords are not imported. `ownbrowse --import [chrome|firefox|edge|brave|<Arc file>]` only shows what it would find. **It has not been tested on a real profile yet** (only on synthetic ones): if you run it, tell us what happened. Details and limits in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), section 7.

## Terminal
Command bar → **"New terminal…"**: a real terminal in a tab (the system shell, Claude Code if installed, and those the agent proposes in `terminals.json`). Sites and plugins do not open terminals. Tested only on macOS for now (Windows and Linux depend on CI). Details in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), section 8.

## Approval and the gear
By default the browser **does not ask for approval** for plugins you install, nor for boosts and terminals the agent proposes: they take effect directly. In the gear (Settings) you turn on **"Require my approval"** and start reviewing each one first. That choice is sealed outside the folder the agent edits, so it cannot change it. In either mode, **the agent never installs plugins nor opens terminals**: that is always your action.

## Extras
- **Boosts:** per-site styles (CSS) that the agent proposes in `boosts.json`; they take effect as soon as they are saved (with the lock on, only after you read and turn them on) and you turn them off in "Boosts: per-site styles…". CSS only, no code runs on the site.
- **Archived tabs:** with `archive_after_hours` (off by default), idle loose tabs leave the bar and stay recoverable ("Archived tabs…").
- **Notes:** "Notes…" in the command bar: type and press Enter. They live in private `.md` files on your computer.
- **Plugin panels:** a page of the plugin in an isolated tab, with no network (example in `examples/plugins/clock-panel/`).

## Welcome page
The first time you open Ownbrowse, a **welcome page** explains how to use it: the command bar, spaces, pinned tabs, asking the agent, notes, boosts, the terminal, plugins, the safety model and where your files live, with the shortcuts of *your* `keys.json` and buttons for the main tools. Open it again from the command bar ("How to use Ownbrowse…"). It follows the interface language.

## Logo and icon
The logo is a seal (a round stamp with an "O"). It shows at the bottom of the sidebar (`"show_logo"` in `settings.json`) and is the app icon. To use your own, **copy a file into `~/.config/ownbrowse`**: `logo.svg` or `logo.png` (sidebar, up to 512 KB; SVG must be plain, with no scripts) and `icon.png` (Dock/window icon, a PNG up to 2 MB). They apply live; a file that is not acceptable is ignored. The installer's own icon (Finder, shortcuts) is not changed by this.

## Language
The code, identifiers, file formats and docs are in English, so anyone can contribute. The interface is in English with a **pt-BR translation**: `"language": "auto"` in `settings.json` follows the system language (or pick `"en"` / `"pt-BR"`). To add a language, see `src/main/i18n.js` and `locales/`. The agent guide is always in English.

## Installing an unsigned build
The installers are **not code-signed** yet, so macOS and Windows warn that the app is from an unidentified developer. On macOS: open the app once with right click, **Open**, then confirm (or *System Settings, Privacy & Security, Open Anyway*). On Windows: *More info*, then *Run anyway*. Check the download against `SHA256SUMS.txt` in the release.

## License
MIT, see [`LICENSE`](LICENSE). Contributions are welcome: see [`CONTRIBUTING.md`](.github/CONTRIBUTING.md); security reports go through [`SECURITY.md`](.github/SECURITY.md).

## Architecture and contributing
Read [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): how it works today, the security model, the git plugins proposal, the roadmap and the open decisions.

## Structure
`src/main/main.js` (window, tabs, menu, config watcher) · `src/preload/preload.js` (bridge) · `src/main/url.js` (pure rules, validation, single source of actions and fields) · `src/main/guide.js` (generates the agent guide) · `src/shell/` (interface) · `defaults/` (default config)
