# Ownbrowse with Rust and CEF

The Rust process manages windows, spaces, storage and native dialogs. Chromium Embedded Framework renders websites. The address bar, sidebar and settings run in the packaged local shell. The host checks the sending browser and frame before serving privileged requests. Website frames, the editable interface and plugins have separate capabilities.

## Everyday use

- Open **Favorites** below the pins in the Arc sidebar to browse folders. Drag links or folders to reorder or move them, or use their edit controls. The editor also changes a title or icon.
- Use the address bar to navigate or search. The command palette opens with Cmd/Ctrl+L for the current tab and Cmd/Ctrl+T for a new tab. Split view lets you choose a second tab. Restored tabs load when selected.
- Open **Page tools** for find, zoom, print, history, notes and recently closed tabs. Downloads have their own panel. Private spaces use ephemeral website storage. Normal spaces keep separate website sessions by default and offer a shared-session preference.
- Open **Settings** to change the theme and layout, edit the interface, manage permissions, logins and plugins, or check for updates. An agent uses the selected local CLI and its existing authentication. Terminal profiles show which program will run.
- Choose **Import browser data** on the welcome page. The review shows the available categories for the selected source. Ownbrowse, Chromium-family browsers, Firefox and Arc store different data. A bookmark export can also be selected directly.

## Data and upgrades

The CEF profile directory is `~/Library/Application Support/ownbrowse-cef` on macOS, `%LOCALAPPDATA%\ownbrowse-cef` on Windows and `$XDG_DATA_HOME/ownbrowse-cef` (default `~/.local/share/ownbrowse-cef`) on Linux. Favorites, notes, history, preferences and normal spaces use this directory. Imported copies can be edited independently of their source.

The first upgrade from Electron uses a full installer. Use the welcome-page import to bring over your data, then sign back in to websites. For saved passwords, the password manager offers an explicit CSV import. An exported CSV contains plaintext credentials. Offline export utilities are also available. [Snapshot formats](migration/README.md)

## Build and test

Use Node, Python 3.12+, Rust/Cargo and the native toolchain. macOS ARM64 requires the Xcode Command Line Tools, CMake and Ninja. On Windows x64 run from a Visual Studio x64 Native Tools prompt with the Windows SDK. Linux x64 requires the CEF system dependencies, D-Bus development headers and working user namespaces for renderer sandboxing. SDK downloads and the Rust bindings are pinned in the repository. [Packaging requirements](packaging/README.md)

```sh
npm ci --ignore-scripts
npm start
node --test experiments/rust-cef/ui/ui.test.cjs
python3 -B -m unittest discover -s experiments/rust-cef/migration
```

With the pinned SDK available in CEF_PATH, run `cargo test --manifest-path experiments/rust-cef/Cargo.toml --locked --release --features native-vault --lib`. The macOS, Linux and Windows package tests under `tests/` exercise installed or staged native binaries against synthetic data and loopback pages. Node UI tests use a simulated host. Stable and experimental packages have distinct identities. [Package workflow](../../.github/workflows/experimental-rust-cef.yml) · [Full-installer updates](updates/README.md)
