# Ownbrowse Rust + CEF experiment

This is a separate experimental application, not the stable Ownbrowse and not a replacement for an existing installation. Stable packaging, updater, Electron code and profile are intentionally unchanged.

## Acceptance

- A Rust host opens its packaged HTML/CSS/JS interface in CEF, using a distinct application identity and profile directory.
- The shell can navigate HTTPS/HTTP, switch between two views and request split mode. Same-document history in each view and capability support are tested only when noted in the evidence.
- The shell bridge has a closed action set. Only the dedicated, top-level local shell may use it. Remote pages and frames cannot invoke it, and privileged navigation never loads a remote document.
- Input that is not a supported web URL is rejected by the host. Navigation does not read the user's stable browser profile or migrate cookies, saved logins, permissions or data.
- Editing the interface files changes the lab shell. The release note must distinguish reload/restart from live hot reload, and must not claim existing custom interface compatibility without proof.

## Migration boundary

This first slice tests the architecture, not full feature parity. Before making it the default browser, reimplement and verify profile isolation/private sessions, restore and sleeping tabs, pins and favorites, imports, permissions and passwords/keychain, downloads, context menus, find and print, accessibility and IME, agents/undo, terminal, plugins, upgrade/rollback, and the desktop installers on all three systems. Nothing in this experiment is fed to the stable updater.

## Build and test

The [experimental Actions workflow](../../.github/workflows/experimental-rust-cef.yml) downloads the exact CEF SDK and packages the isolated app. See [packaging notes](packaging/README.md) for targets and commands. Build with the checked-in lockfile; the cef-rs git revision and CEF SDK must match.

```sh
node --test experiments/rust-cef/ui/ui.test.cjs
python3 experiments/rust-cef/tests/macos-smoke.py /path/to/ownbrowse-cef.app
```

The macOS smoke uses localhost only, validates two content views, split geometry, denied input, the shell/content bridge boundary, and graceful removal of the temporary profile. It uses the trusted development UI override. The packaged UI reads editable assets from disk after a restart; it is not a live reload or a drop-in replacement for the Electron interface. The address field displays the last requested URL, not a verified address after a redirect; do not use this laboratory app for sign-in or sensitive browsing.
