# Ownbrowse Rust CEF experiment packages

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

The workflow runs only for `experimental/rust-cef` or
`experimental-rust-cef-*` tags. It uploads short-lived CI artifacts only.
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

The workflow runs the UI unit suite on every runner. It runs
`cargo test --locked --lib` only on native macOS arm64, where this invocation
was validated. Linux and Windows tests would need a validated CEF dynamic
loader setup for the test binary. Their release host builds and payload checks
still run independently.

Packaging checks signatures/layout on macOS, payload extraction on Linux, and
the bootstrap architecture and entry point on Windows. These checks do not
establish renderer sandbox enforcement, native launch parity, or parity with
stable Ownbrowse.
