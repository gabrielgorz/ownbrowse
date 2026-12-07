# Ownbrowse Rust + CEF

This is the application started by `npm start` on `main`. It is still a preview, packaged separately from the released Electron app. It does not replace an existing installation or use its profile. The Electron release and updater remain separate.

## Acceptance

- A Rust host opens its packaged HTML/CSS/JS interface in CEF, using a distinct application identity and profile directory.
- The shell can navigate HTTPS/HTTP, use back, forward and reload, and open or close up to 16 views. Split mode displays the first two tabs and is exited when a tab is opened or closed. The address bar follows the web URL observed by CEF, including redirects, without replacing an in-progress edit.
- Page tools offer native find and zoom. History is in memory by default. An explicitly selected absolute `OWNBROWSE_CEF_HISTORY` path can retain it in a private CEF-only directory. It must not point to the Electron history file.
- The shell bridge has a closed action set. Only the dedicated, top-level local shell may use it. Remote pages and frames cannot invoke it, and privileged navigation never loads a remote document.
- Input that is not a supported web URL is rejected by the host. Navigation does not read the user's stable browser profile or migrate cookies, saved logins, permissions or data.
- Editing the interface files changes the lab shell. The release note must distinguish reload/restart from live hot reload, and must not claim existing custom interface compatibility without proof.

## Migration boundary

This first slice tests the architecture, not full feature parity. Before making it the default browser, reimplement and verify profile isolation/private sessions, restore and sleeping tabs, pins and favorites, imports, permissions and passwords/keychain, downloads, context menus, find and print, accessibility and IME, agents/undo, terminal, plugins, upgrade/rollback, and the desktop installers on all three systems. Nothing in this experiment is fed to the stable updater.

The [offline favorites snapshot](migration/README.md) tests a side-by-side import without a reverse converter. The source Electron favorites stay readable by Electron and are never modified by the import. Abandoning the destination then requires no data conversion to reopen the source. This does **not** carry changes made only in the snapshot back to Electron. A cutover that promises that behavior needs a compatible export or another supported way to keep those changes. Neither profile may be reused as the other runtime's Chromium directory.

The first compatibility boundary for reusing the existing shell is its content rectangle. The CEF shell sends `area` with `x`, `y`, `width` and `height` in shell coordinates, analogous to Electron's `nav.area`. The host clips it to the window before sizing site overlays. This does not yet load the legacy shell, which still needs the rest of its bridge contract.

## Build and test

From the repository root, use `npm start` with Node, Python 3.12+, `curl`,
Rust/Cargo (the native target installed), and the platform's build tools.
On Apple silicon install the Xcode Command Line Tools. On Windows x64
run from the x64 Visual Studio Native Tools prompt with the Windows SDK.
On Linux x64 use a desktop session with the CEF dependencies and Chromium
user namespaces available. There is no fallback that disables the sandbox.

The [experimental Actions workflow](../../.github/workflows/experimental-rust-cef.yml) downloads the exact CEF SDK and packages the isolated app. See [packaging notes](packaging/README.md) for targets and commands. Build with the checked-in lockfile; the cef-rs git revision and CEF SDK must match.

```sh
node --test experiments/rust-cef/ui/ui.test.cjs
python3 experiments/rust-cef/tests/macos-smoke.py /path/to/ownbrowse-cef.app
```

The macOS smoke uses localhost only and validates tab creation and close, a redirect, history traversal and clearing, zoom, split geometry, denied input, the shell/content bridge boundary, and graceful removal of the temporary profile. It uses the trusted development UI override. The packaged UI reads editable assets from disk after a restart; it is not a live reload or a drop-in replacement for the Electron interface. Do not use this laboratory app for sign-in or sensitive browsing.
