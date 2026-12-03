# 001 Password manager (save, fill, manage)

Owner: developer "passwords". Branch `feat/passwords`. Selftest marker `[selftest:passwords]`.

## Goal
Like any browser: when the person logs in to a site, offer to save the login; next time offer to fill it; let them see, edit, delete, import and export saved logins. Everything stays on this computer, encrypted with the operating system's keychain.

## Non-goals
Sync between devices. Importing from another browser's live profile (it is encrypted with that browser's key and reading it means touching real data; CSV import only). Passkeys. Breach checks (no network).

## Files (new unless noted)
- `src/main/passwords.js` pure rules: origin matching, form-submit validation, CSV parse/format, entry validation, "never save" list. Fully unit-tested.
- `src/main/passwordshost.js` storage, IPC, prompts. Registered from `main.js` with one line.
- `src/preload/page-preload.js` the only page-side code: detects a submitted login form and a fillable form, talks to main. Runs in the isolated preload context (no page JS access to it).
- `src/shell/` a small "Save password?" bar and a "Passwords" manager overlay (DOM only, no `innerHTML`); `src/preload/preload.js` gets the new `nav` commands.
- Touch minimally: `main.js` (view creation passes the preload, handler registration), `url.js` (action `passwords` + setting `password_manager`), `locales/pt-BR.json`, `docs/ARCHITECTURE.md`.

## Design
**Storage.** `userData/passwords.json`, outside the config folder (the AI agent must not reach it). Each entry `{ id, origin, createdAt, updatedAt, sealed }` where `sealed` = `safeStorage.encryptString(JSON.stringify({ username, password, note }))` base64. `origin` and nothing else is plain. If `safeStorage.isEncryptionAvailable()` is false (Linux without a keyring), the manager refuses to save, tells the person why, and never falls back to plain text. Write atomically (tmp + rename). Cap 5000 entries, 1 KB per secret field.
**Capture.** `page-preload.js` listens for `submit` (and a click on a submit button as a fallback for script-driven forms) on a form that contains exactly one visible `input[type=password]`; it sends `{ username, password, formKind }` to main with `ipcRenderer.send`. Main computes the origin itself from `event.senderFrame` (never from the message), accepts only `https:` and `http://localhost|127.0.0.1`, only from the **top frame** or a frame whose origin equals the top frame's. Ignore empty passwords and passwords equal to the saved one.
**Prompt.** Main tells the interface (not the page) to show a bar in the sidebar: "Save password for example.com?" with Save, Not now, Never for this site. Update flow when the username exists with a different password: "Update password?". The bar auto-hides on navigation to another origin.
**Fill.** When a page has a username+password form and saved logins exist for its exact origin, the interface shows a small "Fill saved login (n)" button for the active tab. Clicking it (a trusted gesture in the interface, never in the page) asks main to send the chosen entry to that tab's top frame; `page-preload.js` fills using the native value setter and dispatches `input` + `change`. If several entries match, the person picks the username first. **Never fill automatically, never fill into a cross-origin iframe, never expose a password to the page before the click.** Exact origin match only (scheme + host + port); no subdomain or suffix matching.
**Manager.** Overlay opened from the gear ("Passwords…") and the command bar: search, list (site, username), reveal/copy (copy clears the clipboard after 30 s; reveal needs a confirm click, and Touch ID on macOS through `systemPreferences.promptTouchID` when available), edit, delete (moves to a recoverable `.removed` list for 30 days? No: confirm then delete; document it), "never saved" sites list, export CSV (explicit warning: the file is plain text) and import CSV (Chrome/Firefox/generic columns `url,username,password,name`; preview counts; skip duplicates).
**Setting.** `password_manager` boolean in `settings.json`, default `true`; false disables capture and fill entirely. Private spaces (spec 004) never save.
**Agent isolation.** The guide for the agent states that saved passwords are not available to it and must not be requested.

## Security checks (the reviewer will test these)
- No plain-text secret in `passwords.json`, logs, errors, notices or the selftest output.
- A page cannot call any password command: the preload exposes **nothing** to the page world; main validates the sender frame for every message.
- Hostile cases: lookalike origin, subdomain, `http` for a saved `https`, iframe from another origin, form with two password fields, huge values, field names crafted to look like a username.
- The file is written with mode 0600; a corrupt file is moved aside and the manager starts empty (never crashes, never deletes silently).

## Acceptance (selftest block at the marker, against a local test server with a synthetic login page)
1. Submitting the login form makes the interface show the save bar; Save writes an entry; the file contains no password text.
2. Visiting the same origin again shows "Fill saved login"; clicking fills both fields; a different origin (other port) shows nothing.
3. Cross-origin iframe with a password form: no bar, no fill.
4. Update flow, Never-for-this-site, delete, CSV export/import round trip (synthetic data), `password_manager: false` turns everything off.
5. Unit tests for `passwords.js` (origin rules, CSV, validation, never-list).
Never read real browser data. Tests use `OWNBROWSE_DATA` temp folders; in test mode `safeStorage` may be unavailable: provide a test-only encryption double enabled only under `--test`, and say so in the report.
