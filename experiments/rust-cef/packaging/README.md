# Ownbrowse Rust + CEF packaging

## Production installers

Run `npm ci --ignore-scripts` in the project root to install the locked terminal UI and packaging dependencies. `npm run package` builds a native Rust release with `native-vault` and stages the application under `dist/Ownbrowse-<version>-<target>/`. `npm run installer` produces the installer, CEF-specific manifest and `SHA256SUMS.txt` in `dist/`. Each command builds for the current supported architecture. The staged product includes the CEF runtime, native vault, bundled Node, plugin examples and the local xterm renderer.

macOS arm64 produces `Ownbrowse.app` with bundle ID `dev.ownbrowse.app` in a DMG. Windows x64 packages the staged CEF payload with the original per-user NSIS installer identity. Linux x64 packages `/opt/ownbrowse/ownbrowse` as Debian package `ownbrowse` and as an executable AppImage. Linux builds require `libdbus-1-dev`, `dpkg-deb` and `squashfs-tools`. The two AppImage build tools are checked against pinned SHA-256 values. Installing the browser leaves data migration to the explicit import flow.

The stable release workflow accepts the exact version tag matching npm and Rust, verifies its commit and requires the complete three-platform matrix. Its macOS job runs the mounted DMG, Windows installs and uninstalls the NSIS payload, and Linux launches the installed DEB and AppImage as an unprivileged user and checks renderer sandbox evidence. The publisher verifies all four installers, their CEF manifests and all uploaded GitHub asset digests before making a draft release visible. The filenames, update channels and checksum contract are documented in [Full-installer updates](../updates/README.md).

A push to `candidate/rust-cef-stable` runs the same stable matrix at the exact push commit with read-only repository permissions. The candidate artifact provides the combined checksums. When a reviewed `updates/compatible-ui-hosts/<version>.json` explicitly lists tested native host hashes, candidate and tag jobs also build the two lightweight UI assets from the actual staged production shell and include their checksums. Without a declaration for that version the release contains the full installers and their manifests.

## Experimental packages

These packages are for testing only. They do not replace Ownbrowse, use its
updater, register as the default browser, or migrate its profile. The host
creates a private temporary CEF profile. Use synthetic pages and test data.
Installer identities, executable names and paths are separate from stable
Ownbrowse. No installer is publisher-signed or notarized. macOS uses ad hoc
signatures to seal the app, helpers and framework for local ARM64 execution.

| Target | Package |
| --- | --- |
| macOS arm64 | DMG containing `ownbrowse-cef.app` |
| Windows x64 | Per-user NSIS EXE with a sandbox bootstrap and the Rust host DLL |
| Linux x64 | DEB and, with the pinned tools, AppImage |

The workflow also builds experimental artifacts on `main`, `experimental/rust-cef` and
`experimental-rust-cef-*` tags. These runs upload short-lived CI artifacts.
`SHA256SUMS` verifies artifact integrity, not publisher identity.

## Local macOS build

From `experiments/rust-cef`, with Rust, Python 3.12+, Xcode Command Line Tools,
CMake and Ninja installed:

```sh
work=$(mktemp -d)
export CEF_PATH="$work/cef-sdk" CARGO_TARGET_DIR="$work/cargo-target"
python3 packaging/cef-sdk.py macosarm64 "$CEF_PATH"
cargo build --locked --release --bin ownbrowse-cef --bin ownbrowse-cef-helper
python3 packaging/stage.py macosarm64 "$CEF_PATH" "$CARGO_TARGET_DIR/release" ui "$work/stage" "$CEF_PATH"
bash packaging/package-unix.sh macos-arm64 "$work/stage" "$work/artifacts"
(cd "$work/artifacts" && shasum -a 256 README.md *.dmg > SHA256SUMS && shasum -a 256 -c SHA256SUMS)
```

Reuse an existing, independently verified flattened .31 SDK by setting
`CEF_PATH` to its absolute path before the SDK step. That step checks its
metadata without downloading. If a local flattened SDK is missing the notices,
pass the original verified SDK root as the last argument to `stage.py`.
The download path uses exact archive names and publisher SHA-1 values from the
[CEF builds CDN](https://cef-builds.spotifycdn.com/index.html). Staging ships
CEF notices and exact archive metadata.

The Linux build embeds an executable-relative loader path and packages no
setuid helper. It requires a system where the CEF namespace sandbox is
available. AppImage also needs FUSE or extract-and-run support. Do not disable
the browser sandbox to work around host restrictions. The Windows installer
requires the CEF bootstrap and refuses to package a DLL without `RunWinMain`.
See the workflow for the native Windows and Linux build commands.

The matrix runs the shell and update suites on all three runners, Rust host tests on macOS and Windows, and installed package smoke tests under the platform sandbox. macOS uses ad hoc signatures. Production packages have no publisher signature or notarization.
