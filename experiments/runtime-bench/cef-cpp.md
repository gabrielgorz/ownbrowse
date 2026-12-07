# CEF C++ cefsimple on macOS arm64

This is the official CEF `cefsimple` sample compiled and linked locally in
Release from the standard SDK, with no source changes. The benchmark bundle
was smoke-tested without its native menu nib (see below). The pin matches the CEF version in
cef-rs tag `cef-v156.7.0+156.0.31`. The comparison uses Views with Alloy
style, not the sample's default Chrome style or its native-window path.

## Download and build

[Official build index](https://cef-builds.spotifycdn.com/index.html#macosarm64)
([JSON metadata](https://cef-builds.spotifycdn.com/index.json)).
CEF is `156.0.31+ge603d97`, Chromium is `156.0.8078.100`. The standard
macOS arm64 archive is 312,244,444 bytes. SHA-1 is the published transport
checksum, not an independent signature.

```sh
sdk_dir=$(mktemp -d /tmp/ownbrowse-cef-cpp31.XXXXXX)
(
  set -eu
  cd "$sdk_dir"
  archive='cef_binary_156.0.31+ge603d97+chromium-156.0.8078.100_macosarm64.tar.bz2'
  curl -fLS 'https://cef-builds.spotifycdn.com/cef_binary_156.0.31%2Bge603d97%2Bchromium-156.0.8078.100_macosarm64.tar.bz2' -o "$archive"
  printf '%s  %s\n' 3e6b33a30672188f09539383715a1df76b742571 "$archive" | shasum -a 1 -c -
  tar -xf "$archive"
  cd "${archive%.tar.bz2}"
  cmake -S . -B build -G Ninja -DPROJECT_ARCH=arm64 -DCMAKE_BUILD_TYPE=Release
  cmake --build build --target cefsimple -j 2
)
```

The full build recipe needs Xcode's `ibtool`. On macOS 26.5.2 (25F84) with
AppleClang 21.0.0, CMake 4.4.3 and Ninja 1.13.2, the Command Line Tools
compiled and linked the app and all helpers and staged the framework.
Ninja exited 1 on the final post-build command because `ibtool` requires
Xcode to compile `MainMenu.xib`. The staged app still launches without the
nib. No build sources were patched and no toolchain was installed or switched.
With an existing full Xcode installation, select it per command with
`DEVELOPER_DIR` to try the complete build. That path was not tested here.

## Launch

Start a synthetic HTTP fixture on loopback and set `fixture_port`. Launch
the executable directly and leave the framework and helpers in the bundle.

```sh
app="$sdk_dir/cef_binary_156.0.31+ge603d97+chromium-156.0.8078.100_macosarm64/build/tests/cefsimple/Release/cefsimple.app"
run=$(mktemp -d /tmp/ownbrowse-cef-cpp-run.XXXXXX)
mkdir "$run/home" "$run/tmp" "$run/profile"
HOME="$run/home" CFFIXED_USER_HOME="$run/home" TMPDIR="$run/tmp" \
  "$app/Contents/MacOS/cefsimple" \
  --url="http://127.0.0.1:$fixture_port/" --cache-path="$run/profile" \
  --use-alloy-style --disable-background-networking --disable-quic \
  --proxy-server=http://127.0.0.1:1
```

Omit `--use-native` so the sample takes the Views path. Do not pass
`--no-sandbox`. The dead proxy and network flags limit incidental traffic.
They do not enforce OS-level egress isolation.

## What the sample exercises

In the pinned SDK's `tests/cefsimple/simple_app.cc`,
`OnContextInitialized` reads `--url`, selects `CEF_RUNTIME_STYLE_ALLOY`
when requested, and defaults to a `CefBrowserView` in a top-level
`CefWindow`. Without the Alloy switch, it uses the default Chrome style.
Always supply a fixture URL because the sample otherwise defaults to Google.

The macOS entry point (`cefsimple_mac.mm`) loads the bundled CEF framework
dynamically, installs its `NSApplication` implementation, initializes CEF,
and owns its message loop and shutdown. CMake sets `USE_SANDBOX=ON` by
default on this SDK, defining `CEF_USE_SANDBOX`. In
`process_helper_mac.cc`, each helper initializes `CefScopedSandboxContext`
before loading the framework and calling `CefExecuteProcess`. This checks
the sample's bootstrap path, not what the sandbox permits or denies.

## Smoke evidence

Run on the benchmark machine with
`python3 /tmp/ownbrowse-cef-cpp31.Pl4YyT/smoke.py`. The executable,
framework and renderer helper were verified as arm64 Mach-O. A first
launch timed out after 20 s with no fixture request. A second launch
with a new temporary home returned HTTP 200 for `/` and HTTP 204 for
`/ready` after two renderer animation-frame callbacks. The smoke exited 0
after verifying the app process group was gone. The renderer reported
Chrome 156 and its process arguments included `--seatbelt-client` without
`--no-sandbox`. No timing or sandbox enforcement assertion is inferred.

Keep `HOME` and `CFFIXED_USER_HOME` temporary even with the cache flag.
CEF warned about the default root cache path and used
`Library/Application Support/CEF/User Data` under the temporary home.
No real profile, external page, native menu behavior, distribution
signing, or benchmark run was validated.
