# Matched CEF validation

Local work on spike/browser-runtime-performance. No push, release, or installed browser change.

## Protocol

Apple M1 Pro, macOS 26.5.2. CEF 156.0.31+ge603d97, Chromium 156.0.8078.100. Verified exact same framework executable SHA-256 in both applications:
`3088635f27b47e3a3d39ca86f43aa10935af861e61c78bc6c135e342a294191e`.

Both examples use CEF Views/Alloy, 800×600 preferred window, release builds, a fresh temporary profile each run, same localhost page, same sandbox/GPU/default options, and shared flags `--use-alloy-style --use-mock-keychain` plus the bench network controls. The mock keychain is only for the fixture. Both bundles lack a compiled menu nib because the machine has the Command Line Tools and no ibtool. The Rust example has a local switch fix to restore C++-equivalent default Views and bundles Release binaries. See [C++ build](cef-cpp.md) and [Rust build](cef-rust.md).

Two batches, 30 launches per host per batch, alternating launch order every pair. Machine disk caches were not flushed. Readiness is a localhost HTTP request after two animation frames. Synchronous layout changes verified by observed column offsets. RSS is process-tree summed RSS sampled after layout; shared memory can be counted more than once. These are matched samples, not identical host glue and not a benchmark of six tabs, real sites, or a production Ownbrowse port.

## Results

| Metric | C++ | Rust |
|---|---:|---:|
| Spawn → ready p50, all 60 runs per host | 399.4 ms | 403.2 ms |
| Spawn → ready p95, batch 1 | 447.0 ms | 630.8 ms |
| Spawn → ready p95, batch 2 | 617.3 ms | 445.6 ms |
| First page request → ready p50, batch 2 | 17.3 ms | 18.0 ms |
| Layout p50/p95, batch 2 | 0.20 / 0.40 ms | 0.20 / 0.40 ms |
| Process-tree RSS p50, all runs | 598.3 MiB | 599.5 MiB |
| Installed sample bundle (logical size) | 330.00 MiB | 328.94 MiB |

Rust minus C++ median of 60 paired startup deltas was +7.8 ms. Naive bootstrap 95% interval: −10.4 to +15.0 ms, exploratory only, not adjusted for serial correlation. The direction of the tail difference changes across batches. No consistent speed or memory benefit that warrants choosing one host language over the other. The Rust main executable was 658,528 bytes versus 946,344 bytes for C++, but the whole package differed by only 1.06 MiB; framework dominates.

Raw data for [batch 1](results-cef-matched-run-1.json) and [batch 2](results-cef-matched-run-2.json).

## Installer validation

- **Windows EXE**: exact NSIS installer ran silently under Wine 8 in offline amd64/QEMU Docker with an isolated prefix. It installed the application and the installed payload generated the expected 900×640 image with the same SHA-256 as macOS. No native Windows or uninstall test.
- **Linux DEB**: payload previously extracted and run in offline amd64 environment, with matching image hash. No system-wide installation.
- **Linux AppImage**: direct launch and extract-and-run fail with Exec format error (126) in amd64 emulation, before any FUSE mount. The exact file was extracted manually, and its AppRun generated the matching image offline. Native Linux FUSE launch remains unverified.
- **Mac DMG**: verified and mounted read-only; matched the built binary byte for byte and ran the payload.

Evidence: /private/tmp/ownbrowse-qa.NYEBr1/ for Wine and AppImage and /private/tmp/ownbrowse-runtime-lab-delivery/ for packages and original hashes. None of these tests replaces native Windows, native Linux/FUSE, or code signing tests.
