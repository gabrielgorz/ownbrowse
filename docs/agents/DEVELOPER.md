# Developer guide (for any AI agent or person)

This file is tool-neutral: it works for any agent that can read files and run a shell. Nothing here depends on a vendor.

## Before you start
1. Read your **spec** in `docs/specs/` completely. It names the files you own and the acceptance checks. Do not widen the scope.
2. Read `docs/ARCHITECTURE.md` sections 1-6 (trust boundaries) and `docs/agents/PROJECT.md` (project rules). Layout: `src/main` (main process, one `*host.js` per feature, pure rules in the plain `*.js`), `src/preload`, `src/shell` (the interface, no network), `test/url.test.js` (pure logic), the selftest inside `src/main/main.js`.
3. You work in your own git worktree and branch (given in the task). Never touch another worktree. Never push. Commit on your branch.

## Rules that do not bend
- **Never read the user's real data** (browser profiles, history, bookmarks, passwords, keychain). Tests use synthetic fixtures and temporary folders only.
- **Security first**: the interface has no network; pages get no Node; every new bridge (`ipcMain`) validates sender and arguments; a feature never trusts a value that came from a page or from the agent folder. Prefer a whitelist.
- **English everywhere in code and docs.** Every user-visible text goes through `tr("English text")` and gets a pt-BR entry in `locales/pt-BR.json`.
- **Smallest change that is complete.** No abstractions nobody asked for. Match the surrounding style. Comments only for the non-obvious why.
- **Honesty**: say what you did not verify. Do not claim a test passed without running it.

## Tests (important)
- Run only what your change needs: `npm test` (fast, pure logic) and a **targeted** check of your feature. Do **not** run the full selftest (`npx electron . --test`, ~4 min) after every edit; run it **once**, at the end, before you report.
- Add unit tests to `test/url.test.js` for pure rules. For behavior on screen, add one block to the selftest in `src/main/main.js` at the marker named in your spec (`// [selftest:<area>]`), and verify it with a small CDP/harness script first (see how previous features did it: launch `npx electron . --remote-debugging-port=<port>` with temporary `OWNBROWSE_HOME` / `OWNBROWSE_DATA` folders).
- Run one Electron at a time per worktree; use temp folders; kill only the Electron you started.

## Finishing
1. `npm test` passes; your targeted checks pass; the full selftest passes once.
2. Update `docs/ARCHITECTURE.md` (one short paragraph on what you added and its limits) and `README.md` only if the spec says so.
3. Commit with a clear message. Then report to the manager (channel given in the task): branch name, commit list, what you verified, what you did not, risks.
