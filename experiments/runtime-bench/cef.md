# CEF benchmark launcher on macOS arm64

The official CEF `cefclient` Release sample ran without installation, compilation,
re-signing, or a `--no-sandbox` override on macOS 26.5.2 (25F84), Apple Silicon.
Use it as the CEF sample baseline, not as a measurement of a Rust host or Ownbrowse.

## Artifact

- CEF `156.0.34+g69a489b`, Chromium `156.0.8078.129`, official macOS ARM64 sample
  application. The app identifier is `org.cef.cefclient`. The main executable,
  framework, and renderer helper are native arm64 Mach-O. The main executable is
  ad hoc linker-signed.
- [Official build index](https://cef-builds.spotifycdn.com/index.html#macosarm64)
  and [pinned archive](https://cef-builds.spotifycdn.com/cef_binary_156.0.34%2Bg69a489b%2Bchromium-156.0.8078.129_macosarm64_client.tar.xz).
- Download: **105,552,644 bytes (100.7 MiB)**. `cefclient.app`:
  **346,265,136 bytes (330.2 MiB)**, sum of regular-file logical lengths
  without following symlinks. This is the sample bundle, including its embedded
  framework and helpers, not the extracted SDK or an Ownbrowse installer.
- SHA-1 matched the official build index. Download and extract with:

```sh
cef_dir=$(mktemp -d /tmp/ownbrowse-cef.XXXXXX)
(
  cd "$cef_dir" || exit 1
  archive='cef_binary_156.0.34+g69a489b+chromium-156.0.8078.129_macosarm64_client.tar.xz'
  curl -fLS 'https://cef-builds.spotifycdn.com/cef_binary_156.0.34%2Bg69a489b%2Bchromium-156.0.8078.129_macosarm64_client.tar.xz' -o "$archive" &&
    printf '%s  %s\n' 063af14add290c8d6c90eee3f87cb98ddc815e08 "$archive" | shasum -a 1 -c - &&
    tar xf "$archive"
)
```

## Launch

Start the benchmark fixture on loopback first and pass its port as
`fixture_port`. Use the bundle executable directly to get the main PID when
launched in the background. Keep the helpers and framework in the bundle.

```sh
app="$cef_dir/cef_binary_156.0.34+g69a489b+chromium-156.0.8078.129_macosarm64_client/Release/cefclient.app"
run=$(mktemp -d /tmp/ownbrowse-cef-run.XXXXXX)
mkdir "$run/home" "$run/tmp"
HOME="$run/home" CFFIXED_USER_HOME="$run/home" TMPDIR="$run/tmp" \
  "$app/Contents/MacOS/cefclient" \
  --url="http://127.0.0.1:$fixture_port/" --cache-path="$run/profile" \
  --disable-background-networking --disable-quic \
  --proxy-server=http://127.0.0.1:1
```

Loopback bypasses Chromium's proxy by default. The dead loopback proxy and flags
limit incidental network use, but are not an OS-level egress guarantee.

## Evidence and limits

Smoke command on the benchmark machine: `python3 /tmp/ownbrowse-cef.uocVOk/smoke.py`.
The synthetic fixture served `GET /` with HTTP 200 and received `GET /ready`
with HTTP 204 after two renderer animation-frame callbacks. The user agent
reported Chrome 156, with the exact build pinned by the verified archive.
The smoke exited 0 and verified its process group was gone. The extracted app
and smoke remain under `/tmp/ownbrowse-cef.uocVOk` for the benchmark runner.

This confirms local navigation and renderer JavaScript. The callback is not a
first-paint or keyboard-to-paint measurement. The sample uses a C++ CEF Views
shell with Chrome runtime styling, not a minimal cef-rs host, and contains no
Ownbrowse UI, profile policy, or product integration. Do not attribute any
sample comparison to Rust or a runtime migration. No Rust build, timing, memory,
sandbox enforcement, signing/notarization, or external websites were tested.
