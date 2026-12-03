# 003 Library pages: bookmarks with folders, history, downloads

Owner: developer "library". Branch `feat/library`. Selftest marker `[selftest:library]`.

## Goal
Real screens to manage what the browser already stores: bookmarks (with folders), history and downloads, instead of only the command bar and a panel.

## Files
New `src/main/internalpages.js` (a small reusable host for isolated built-in pages, generalizing what `welcome.js`/`openWelcome` does: isolated in-memory session, `data:` page built by a pure function, a bridge limited to a whitelist re-checked in main), `src/main/librarypages.js` (pure HTML builders and actions), `src/preload/library-preload.js`. Touch minimally: `bookmarks.js` (folders), `history.js` (delete entries/ranges), `downloads.js`/`main.js` (list, open file, show in folder, remove from list), `url.js` (actions `bookmarks-page`, `history-page`, `downloads-page` + keys: Cmd/Ctrl+Shift+O, Cmd/Ctrl+Y, Cmd/Ctrl+Shift+J), `locales/pt-BR.json`, docs.
Do not change the welcome page behavior; you may refactor it to use the new host if the welcome selftest checks still pass.

## Design
- Each page is a built-in tab (like Welcome, kind `home`-style but a distinct `kind: "library"` and `library: "bookmarks|history|downloads"`), one per type, never sleeps, not archived, not bookmarkable.
- **Bookmarks**: data model gets folders: `bookmarks.json` version bump with migration (flat list → root items; keep the bookmark bar import logic working). Actions through the bridge: list, search, create folder, rename, move (drag or "Move to…"), delete (confirm), open (new tab / current). The star keeps working and files new bookmarks in "Unsorted".
- **History**: list grouped by day, search, delete one entry, delete a day, clear all (existing clear stays), open. Keep the per-file size cap and pruning.
- **Downloads**: list finished/active/failed, open, show in folder, remove from the list (never deletes the file), clear list. Only for downloads the app created (existing rule).
- Bridge safety: whitelist of verbs, ids not paths, every argument validated in main; the page has no network and no Node; no file paths are accepted from the page.
- Pages follow theme and language (reuse welcome CSS tokens), responsive, keyboard accessible.

## Acceptance
Unit: folder model (create/rename/move/delete, cycles refused, migration from v1), history deletion rules, bridge whitelist. Selftest block at the marker: open each page by its action; create a folder and move a bookmark; delete a history day; remove a download from the list without deleting the file; a verb outside the whitelist does nothing; a second action focuses the same tab.
