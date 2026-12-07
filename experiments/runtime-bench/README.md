# Ownbrowse runtime benchmark lab

This is a local experiment, not a product build. It does not import any profile or replace the installed browser.

- **Electron**: one temporary sandboxed BrowserWindow, loaded with a local fixture. This is a shell baseline, not the whole Ownbrowse.
- **CEF**: the pinned official C++ sample (`cefclient`) described in [cef.md](cef.md).
- **Servo**: the pinned official Rust demo (`servoshell`) described in [servo.md](servo.md).
- **Own engine**: a small Rust program that parses a deliberately limited HTML subset, lays it out in two columns with a fixed bitmap font, and writes a PPM. No JavaScript, general CSS, network stack, native window, sandbox, accessibility support, or web compatibility. It is a control for how little a subset needs, not a candidate browser.

CEF and Servo render the same HTML/CSS/JS. The local server measures process spawn to a callback after two animation frames, and the page exercises 30 synchronous style/layout changes per run. This is not actual pixels-to-screen, browser chrome, or a public-site benchmark. Peak RSS of the separate Rust run is not comparable to summed browser process RSS taken after the callbacks.

## Run on macOS

Build and test the subset:

```sh
cargo test --locked --manifest-path experiments/runtime-bench/Cargo.toml
cargo build --locked --release --manifest-path experiments/runtime-bench/Cargo.toml
```

Use the exact pinned binaries from the referenced documents and pass absolute paths:

```sh
python3 experiments/runtime-bench/bench.py \
  --electron "$electron_bin" --cef "$cef_bin" --servo "$servo_bin" \
  --native "$rust_bin" --repeat 20 --output /tmp/ownbrowse-runtime-results.json
```

The CLI installer only packages the Rust subset. See [packaging](packaging/README.md) for the DMG, EXE, DEB and AppImage build. It does not contain CEF, Servo or Electron.

## Engine and language choice

Rust is appropriate for portable host policy and the experimental engine. C++ is a useful control for CEF because the official sample is native C++, and avoiding a binding layer can simplify integration. Neither changes the cost of Chromium layout, GPU, JavaScript or child processes by itself. Do not decide between host languages from this experiment. First compare a minimal Rust CEF host against an otherwise identical C++ CEF host (same CEF version, runtime style, GPU and sandbox flags). Then compare embedded Servo with the same host contract. Inspect CPU sampling, startup phases, copies/FFI, RAM and app size before optimizing. Keep the existing HTML/CSS UI and move it only after compatibility gates are met.

## Measured result

Mac arm64, 20 separate launches per option, fresh temporary profile each time. Raw run data: [results](results-macos-arm64.json). OS disk caches were not flushed. Test groups ran sequentially, not interleaved. The p95 is the 19th ordered sample of 20. RAM is MiB and is not unique physical memory.

| Case | Spawn → fixture signal p50 / p95 | Layout operation p50 / p95 | RAM |
|---|---:|---:|---:|
| Electron minimal window 45.5.0 | 351.6 / 413.9 ms | 0.20 / 0.40 ms | 383.5 MiB summed RSS |
| CEF cefclient 156 | 480.8 / 581.5 ms | 0.20 / 0.50 ms | 819.6 MiB summed RSS |
| ServoShell 0.8.0 | 340.6 / 575.8 ms | 0.23 / 0.71 ms | 385.5 MiB summed RSS |
| Own Rust subset, offscreen | 3.8 / 4.3 ms to first bitmap in memory | 0.27 / 0.35 ms including bitmap raster | 3.2 MiB peak RSS of separate invocation |

CEF and Servo startup numbers include their demo hosts and flags; do not infer that CEF or Rust is inherently slower or faster. The Servo median is about 3% lower than Electron here, but its p95 is about 39% higher. A single simple page cannot demonstrate parity, savings with multiple tabs, or responsiveness under a real site load. Rust subset times are not comparable to the three full-engine columns.
