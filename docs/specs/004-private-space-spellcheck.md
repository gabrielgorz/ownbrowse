# 004 Private space and spellcheck

Owner: developer "private". Branch `feat/private`. Selftest marker `[selftest:private]`.

## Goal
An incognito equivalent that fits the existing model (spaces own sessions), and spellcheck in text fields.

## Design
- **Private space**: a space flagged `private: true`, created from the command bar ("New private space") and Cmd/Ctrl+Shift+N is already notes, so use Cmd/Ctrl+Alt+N as the default key. Its partition is a **non-persistent** one (`private-<id>`, no `persist:` prefix); it is **never written to `state.json`** (not the space, not its tabs), history is **not recorded**, bookmarks can still be made explicitly, downloads still go to the downloads folder (warn once), the password manager does not save there (spec 001; leave a clear `isPrivateSpace(spaceId)` helper exported from `src/main/private.js`), zoom/permissions decisions are not remembered, closed-tab stack ignores it. A visible marker: dark-violet space color and a "Private" badge in the sidebar footer.
- Closing the private space wipes its session storage (`ses.clearStorageData()` + `clearCache()`) and removes it. Quitting the app drops it with the rest.
- **Spellcheck**: enable Chromium's spellchecker on all page sessions; languages from the interface language plus `en-US` (`ses.setSpellCheckerLanguages`), respecting availability; setting `spellcheck` (boolean, default true). The context-menu suggestions are spec 002's job: expose `getSpellSuggestions(params)` from `src/main/private.js`? No: keep spellcheck in `src/main/spellcheck.js`, export what spec 002 can call later; do not edit `pageux*` files.

## Files
New `src/main/private.js`, `src/main/spellcheck.js`; touch `main.js` (spaces/partition/state save), `url.js`, `src/shell` (badge, menu item), `locales/pt-BR.json`, docs.

## Acceptance
Unit: partition naming/never-persisted filter. Selftest at the marker: create a private space, open a local test page that sets a cookie, confirm another space does not see it, confirm `state.json` and `history.jsonl` contain nothing from it, close the space and confirm its storage is gone; `spellcheck` setting on/off flips the session setting (assert through the API, not through typed text).
