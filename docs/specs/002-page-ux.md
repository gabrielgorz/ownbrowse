# 002 Page basics: right-click menu, zoom, print, reopen closed tab, restore tabs

Owner: developer "pageux". Branch `feat/page-ux`. Selftest marker `[selftest:page-ux]`.

## Goal
The things everyone expects in the first hour: a context menu on pages, zoom, printing, Cmd/Ctrl+Shift+T, and open tabs coming back after a restart.

## Files
New `src/main/pageux.js` (pure rules: menu model from `context-menu` params, zoom steps/clamp, closed-tab stack, restore filtering) and `src/main/pageuxhost.js` (wiring). Touch minimally: `main.js` (register + `tabs` hooks), `url.js` (actions + keys + settings), `src/shell` only if needed, `defaults/keys.json`, `locales/pt-BR.json`, `docs/ARCHITECTURE.md`, README "Not yet" list.

## Design
- **Context menu** via `webContents.on("context-menu")` on every page tab (native `Menu.popup`, localized with `tr`): link (open in new tab, open in new space? no; copy address), image (open in new tab, copy image address, save image as: goes through the existing download path/sanitizer), selection (copy, search the web for "…" in a new tab), editable (cut/copy/paste/select all + spellcheck suggestions if available), page (back, forward, reload, view source? no, print, inspect element). Never for terminal/panel/welcome tabs. Inspect only opens DevTools of that site tab.
- **Zoom**: Cmd/Ctrl `+`, `-`, `0` (also numpad) change the zoom of the active page tab in steps 25% to 500%; remembered **per origin** in `userData/zoom.json` (versioned, cleaned on read, max 500 origins) and applied on navigation. Show a small notice with the percentage. Actions `zoom-in`, `zoom-out`, `zoom-reset`.
- **Print**: Cmd/Ctrl+P → `webContents.print()` of the active page tab (action `print-page`); menu entry in the context menu.
- **Reopen closed tab**: closing a page tab pushes `{ url, title, space }` (max 25, never about:blank, never private, never internal kinds) on a stack; Cmd/Ctrl+Shift+T (`reopen-tab`) reopens the latest in its space; also a command-bar item "Reopen closed tab".
- **Restore tabs**: `state.json` gains the open (non-pinned) page tabs of every space: `{ url, title, active }`, restored **sleeping** (cheap, like pinned tabs) with the last active tab of the active space woken. Bump `STATE_VERSION`, write the migration, keep `cleanState` strict (http/https only, caps: 200 tabs). Setting `restore_tabs` (boolean, default true). Fix README/ARCHITECTURE sentences that say the session does not persist.

## Acceptance (selftest block at the marker, plus unit tests)
Context-menu model for link/image/selection/editable/page (unit); zoom clamp/steps and per-origin persistence (unit + a real tab); print action calls the print path (stub in test); close → Cmd+Shift+T restores URL and space; relaunch simulation (write state, reload) restores the tabs sleeping and wakes the active one; `restore_tabs: false` disables it; hostile `state.json` entries are dropped.
