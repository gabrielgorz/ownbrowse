# Rust CEF full-package update rules

`rules.cjs` is an offline Node module with no installer, downloader, or host
wiring. Pass `{ release, manifest, target, current }` to `selectUpdate` for a
validated manifest copy or `null`. Add the candidate `bytes` as a Buffer and
pass the same inputs to `verifyCandidate` for a boolean.

- Release metadata uses `tag_name: "experimental-rust-cef-<version>"`,
  `draft: false`, `prerelease: false`, and an `assets` list with a unique
  matching `{ name, size }` entry.
- The manifest has exactly `{ version, platform, arch, type, file, size, sha256 }`.
  Versions use three canonical decimal components of up to nine digits each.
  Sizes are positive safe integers in bytes, and SHA-256 is lowercase hex.
- Supply the local `{ platform, arch }` and installed version independently
  of release metadata. Allowed types are ZIP or DMG on darwin/arm64, ZIP or
  EXE on win32/x64, and ZIP, DEB, or AppImage on linux/x64. Names must match
  `ownbrowse-rust-cef-experiment-<macos|windows|linux>-<arch>.<type>` exactly.

The caller must establish release and manifest provenance and bound the
download before buffering it. Matching length, SHA-256 and format markers
checks integrity and catches format mix-ups. It does not authenticate the
publisher, inspect ZIP entries, establish the packaged application's identity
or architecture, or make an artifact safe to install.

Run `node --test experiments/rust-cef/updates/rules.test.cjs` from the repo root.
The fixtures contain synthetic bytes and are never opened as packages.
