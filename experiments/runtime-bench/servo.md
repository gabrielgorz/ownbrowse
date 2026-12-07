# Servo quick benchmark launcher (macOS arm64)

Use the official ServoShell demo for a localhost engine smoke test. No Rust build or system installation is needed. Tested on Darwin arm64, macOS 26.5.2 (25F84), with `Servo 0.8.0-4e136d8ef` from the [v0.8.0 release](https://github.com/servo/servo/releases/tag/v0.8.0).

| Measurement | Bytes | MiB |
|---|---:|---:|
| Downloaded arm64 DMG | 114,300,318 | 109.01 |
| Extracted Servo.app, sum of regular file sizes, excluding symlinks | 281,928,308 | 268.87 |
| Extracted Servo.app, allocated disk blocks (`du -sk`, converted from KiB) | 282,193,920 | 269.12 |

## Fetch and verify

Run in a scratch shell. The SHA-256 is pinned to the digest shown for the DMG on the official release page, not a digest calculated from the download itself.

```sh
scratch=$(mktemp -d /tmp/ownbrowse-servo.XXXXXX)
cd "$scratch" || exit 1
curl -fLsS --proto '=https' \
  https://github.com/servo/servo/releases/download/v0.8.0/servo-aarch64-apple-darwin.dmg \
  -o servo.dmg || exit 1
printf '%s  servo.dmg\n' bfdc69c789f4214e72955520a81a6ea20142bf1f306001f4bf478917728e9361 |
  shasum -a 256 -c || exit 1
hdiutil attach -readonly -nobrowse -mountpoint "$PWD/mount" servo.dmg || exit 1
ditto mount/Servo.app Servo.app
copy_status=$?
hdiutil detach "$PWD/mount"
test "$copy_status" -eq 0 || exit 1
codesign --verify --deep --strict --verbose=1 Servo.app || exit 1
file Servo.app/Contents/MacOS/servoshell
```

The SHA-256 matched, macOS validated the bundle’s signature (team ID `6YQ46VM57R`), and `file` identified a thin arm64 Mach-O. No Gatekeeper settings or quarantine attributes were changed. Finder launch and notarization were not tested.

## Launch against a synthetic localhost fixture

From the scratch directory above, point the launcher at an already running fixture server bound to `127.0.0.1`. The smoke-test URL was `http://127.0.0.1:53777/` (ephemeral port, no longer listening).

```sh
mkdir -p home tmp config cache data
export HOME="$PWD/home" CFFIXED_USER_HOME="$PWD/home" TMPDIR="$PWD/tmp"
export XDG_CONFIG_HOME="$PWD/config" XDG_CACHE_HOME="$PWD/cache" XDG_DATA_HOME="$PWD/data"
bin="$PWD/Servo.app/Contents/MacOS/servoshell"
"$bin" --version
url=http://127.0.0.1:53777/ # Replace with the fixture server's URL.
"$bin" --config-dir="$PWD/config" --temporary-storage \
  --headless --exit --hard-fail --screen-size=800x600 \
  --device-pixel-ratio=1 --output="$PWD/local.png" "$url"
```

The Python fixture asserted that both `GET /` and an inline script's `GET /js-ran` arrived, that Servo exited with status 0, and that the output had a PNG signature. `file` confirmed an 800 × 600 RGBA PNG (17,475 bytes). Without `--exit`, the same fixture produced a PNG but the launcher was still running when the harness timed out after 20 seconds. The successful run also emitted a one-time OpenGL texture warning. Use a timeout in benchmark automation.

This verifies startup, local navigation, JavaScript execution and screenshot output only. It does not measure startup latency, CPU or RAM, and headless capture is not equivalent to visible-window paint. The demo bundle is not a feature-equivalent Ownbrowse package. GUI, multiprocess/sandbox behavior, WebDriver, site compatibility and Rust embedding were not tested. No public websites were loaded by Servo and no real browser profile was used.
