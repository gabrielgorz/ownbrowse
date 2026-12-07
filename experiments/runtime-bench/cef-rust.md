# Rust CEF cefsimple on macOS arm64

This is the upstream [cef-rs cefsimple example][upstream], not an Ownbrowse
runtime. It uses the same official Release CEF framework as the paired C++
cefsimple build.

## Pin and build

- cef-rs tag `cef-v156.7.0+156.0.31`, commit
  `7b6bf84e76e919790bd61df077e29dc4132eb5e2`, built with Cargo
  `--locked` and the example's default `sandbox` feature.
- CEF `156.0.31+ge603d97`, Chromium `156.0.8078.100`, macOS arm64,
  [official standard archive][sdk]. Verified SHA-1
  `3e6b33a30672188f09539383715a1df76b742571`. No files from .34 were used.
- The build used a private, flattened copy of the SDK's `Release/` contents,
  `cmake/`, `include/`, `libcef_dll/` and `CMakeLists.txt`, with
  `archive.json` from the pinned filename and checksum for `CEF_PATH`.
- Source, build script, lockfile, local patch and bundle are under
  `/tmp/ownbrowse-cef-rust-src`. The upstream macOS bundler defaults to
  debug executables. The local patch selects Cargo release for both the host
  and helper and bundles from `target/release`; the CEF framework is unchanged.

## C++ parity

Both samples take the initial page from `--url=`, use CEF Views by default and
select Alloy with `--use-alloy-style`. Neither sample consumes `--use-views`;
it can be passed to both for a common command line. Do not pass `--use-native`.
At this Rust pin, `simple_app.rs` inverted its own documented Views default.
The local patch changes the `use-native` switch test from `!= 0` to `== 0`,
matching the C++ sample. Both declare an 800×600 preferred window and use
normal show state by default. The Rust handler asserts the effective browser
runtime style in `on_after_created`.

Both place five helper app bundles beside the framework (generic, Alerts,
GPU, Plugin and Renderer). The Rust bundler copies the same helper executable
to those five paths. The C++ build defines a target for each suffix. The native
application glue, framework loading, host and helper code, and generated bundle
metadata still differ. Measurements would compare these two samples, not
isolate a language effect.

[upstream]: https://github.com/tauri-apps/cef-rs/tree/7b6bf84e76e919790bd61df077e29dc4132eb5e2/examples/cefsimple
[sdk]: https://cef-builds.spotifycdn.com/cef_binary_156.0.31%2Bge603d97%2Bchromium-156.0.8078.100_macosarm64.tar.bz2

## Local artifact and smoke

The arm64 release executable is
`/tmp/ownbrowse-cef-rust-src/bundle/cefsimple.app/Contents/MacOS/cefsimple`.
Keep the app intact. The bundle is 344,917,839 bytes (328.9 MiB), summing
regular files. The core framework executable has the same SHA-256 in both
bundles and in the SDK,
`3088635f27b47e3a3d39ca86f43aa10935af861e61c78bc6c135e342a294191e`.
The C++ packaging adds the macOS versioned framework layout and symlinks;
the Rust bundler copies the SDK's flat framework.

The machine only had Command Line Tools, not Xcode's `ibtool`. The Rust
build moved `MainMenu.xib` out of the resource directory before bundling.
Like the paired C++ local bundle, this bundle has no compiled native
`MainMenu.nib`. The CEF Views browser window does not require that menu.
This is a local benchmark artifact, not a distribution build.

Run `python3 /tmp/ownbrowse-cef-rust-src/smoke-mock-keychain.py`. The smoke binds a
synthetic fixture to an ephemeral loopback port and launches the core
executable with:

```sh
HOME="$run/home" CFFIXED_USER_HOME="$run/home" TMPDIR="$run/tmp" \
  "$app/Contents/MacOS/cefsimple" \
  --url="http://127.0.0.1:$fixture_port/" --cache-path="$run/profile" \
  --use-views --use-alloy-style --use-mock-keychain \
  --disable-background-networking --disable-quic \
  --proxy-server=http://127.0.0.1:1
```

The renderer's actual `--user-data-dir` was under the fresh synthetic home,
not at `--cache-path`. CEF warned that `root_cache_path` was unset. Keep
both home variables isolated. The dead proxy is not an OS-level egress
guarantee. The renderer had `--seatbelt-client` and no `--no-sandbox`;
this checks sandbox setup, not its enforcement.

Two fresh synthetic runs with `--use-mock-keychain` returned HTTP 200 for
`GET /` and HTTP 204 for `GET /ready` after two renderer animation-frame
callbacks, then verified the process group was gone. UA reported Chrome
156, with the full version established by the verified archive. Without the
mock keychain, launches timed out at 20 s and 60 s, while a netlog diagnostic
run succeeded after roughly 13 s and logged password-store encryption
unavailable. Use the mock keychain on both candidates for the comparison.
This establishes the smoke workaround, not the exact mechanism of the stall.

No benchmark timings, RSS, product integration, signing or notarization were validated.
The callback proves local renderer JavaScript, not first paint or input latency.
