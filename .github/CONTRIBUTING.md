# Contributing to Ownbrowse

Thanks for helping. The project's premise is **the person owns the browser, and no update undoes what they changed**; every contribution is judged against that and against the security model in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Setup

```
npm install
npm start          # run it
npm test           # pure logic (fast)
npm run selftest   # drives the real interface (about 4 minutes); it uses temporary folders and never touches your own
```

Windows and Linux are not tested by the maintainer's machine: the CI runs the selftest there, so a failing CI on those systems is useful information, not noise.

## Rules that are not negotiable

- **Tests.** A behavior change needs a test that fails without it. Pure logic goes in a small module with a unit test; anything touching the window, tabs or IPC goes in the selftest.
- **IPC, permissions, actions.** A new IPC channel, plugin permission or key action needs a test and a note in `docs/decisions/` (one short file per decision). The main process validates everything it receives.
- **Security.** Site content runs with no Node and no preload; the interface has no network; an approval is never trusted unless it is sealed (`src/main/seals.js`); the agent never installs a plugin nor opens a terminal. Read the "Instructions for the agent" in [`docs/agents/PROJECT.md`](CLAUDE.md): it applies to people too.
- **Tests never read real user data** (browser profiles, history, bookmarks). Use synthetic fixtures.
- **English.** Code, comments, identifiers, file formats and docs are in English. A UI text is its own translation key: `tr("Open the command bar")`, with the translation in `locales/<code>.json`. Never pass CSS class names, ids or values compared in code through `tr()`.
- **Private data stays private.** Do not add telemetry, update checks or any network call that the person did not turn on.

## Plugins

Plugins live in their own repositories. The contract is `api` in the manifest (see `examples/plugins/`). Adding a capability to the contract is a change to the program and follows the rules above.

## Pull requests

Small and focused, with `npm test` and `npm run selftest` passing. Explain what changes for the person using the browser, and what you did not verify (a system you could not test, for example).
