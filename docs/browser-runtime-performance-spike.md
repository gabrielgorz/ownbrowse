# Ownbrowse runtime and layout performance spike

Baseline revision: `b56696c`, 0.2.22, macOS arm64, Electron 45.5.0. Research only. No implementation or runtime switch.

## What we measured

| Metric | Result | Limits |
|---|---:|---|
| Installed app, filesystem bytes outside Electron | 493.0 MiB | Uncompressed .app, not DMG size |
| Electron Framework | 241.3 MiB (48.9%) | Includes Chromium and Electron components |
| Bundled native Copilot SDK | 230.1 MiB (46.7%) | The product's customization UI now calls the installed CLI. The SDK is still exercised by offline native/overlay probes. Audit reachability before deleting. |
| 1 tab | 679 MiB | One run; sum of process working sets counts shared pages multiple times |
| 6 tabs open | 1,224 MiB | Existing benchmark loads five public sites in addition to the initial tab; workload is not controlled across runs |
| 6 tabs, 5 sleeping | 668 MiB | 45% lower by this metric. The selected sleeping tab woke on the same URL. |

The disk breakdown uses file sizes outside Electron and skips symlinks. The in-app measurement prints 480 MiB for disk; do not mix its filesystem accounting with the external breakdown. The memory values are directional, not unique physical RAM. The vault's previous packaged Cmd+T run measured p95 last DOM input to suggestions from 107.6 ms to 4.6 ms after targeted changes, without changing engine. That was not keyboard-to-paint.

## Runtime options

The current v0.2.22 downloads are 204 MiB (macOS DMG), 174 MiB (Windows EXE), 238 MiB (Linux DEB), and 281 MiB (Linux AppImage), rounded to the nearest MiB. For a Mac-style scenario, the compressed column applies the observed DMG ratio of 204/493 ≈ 41% to the estimated installed footprint, rounded. Actual compression varies, especially across system WebView runtimes and across OSes.

| Option | Installed estimate | Mac-style download scenario | Cold startup saved per 1,000 ms baseline | 1-tab working-set savings scenario |
|---|---:|---:|---:|---:|
| Electron, remove the unused bundled SDK if confirmed | 250–280 MiB; direct subtraction 263 MiB | 100–115 MiB | 0 ms assumed if SDK is not on the startup path | ~0 MiB assumed under the same condition |
| Electron + targeted Rust after package trim | 250–290 MiB | 100–120 MiB | 0–80 ms if up to 10% is a measured hotspot made 5x faster | 0–30 MiB if measured buffers or allocations are eliminated |
| Rust + CEF and same HTML/CSS shell | 200–330 MiB | 80–140 MiB | 0–200 ms if host overhead is up to 40% and half is removed | 0–150 MiB if shell/host working-set savings are observed |
| Rust + Wry/Tauri system WebViews | 20–100 MiB app-only | 8–42 MiB app-only | 0–320 ms if up to 40% is replaceable startup work and 80% is removed | No defensible range with an engine change; count all engine helper processes and benchmark on each OS |
| Chromium fork | 220–400 MiB | 90–165 MiB | No credible startup improvement before measurements; use zero in planning | No credible savings prediction; use zero in planning |
| Servo or a new engine | No defensible estimate for a parity build | No defensible estimate | No defensible estimate at equivalent compatibility | No defensible estimate at equivalent compatibility |

Startup ranges are conditional Amdahl scenarios, not a baseline measurement or a claim that CEF/Wry attain the upper end. The new runtime can also regress startup. Disk and working set are independent. Site load time is separate: with equivalent Chromium generation, settings, page, and network, use 0% expected benefit until evidence shows otherwise. WebKit/WebView2/Servo may be faster or slower by site. For a sensitivity example, if rendering is 20–50% of load and becomes 30% faster or slower in duration, total load duration changes 6–15%. Do not substitute this estimate for a multi-site benchmark.

CPU sensitivity (Amdahl): if a trace attributes 10–30% of an interaction to a function that Rust makes 5x faster, total latency falls 8–24% before FFI overhead. An interaction of 100 ms becomes 92–76 ms. If the work is in rendering, disk, network, or round trips, changing the host language alone does not target it.

## Layout options

| Option | Upside | Performance scenario and risk |
|---|---|---|
| Keep HTML/CSS/JS and patch only changed regions | Retain existing themes, clone customization, agent, DevTools, accessibility. Best next move. | If a 40 ms update spends 20 ms rebuilding unchanged nodes, removing 50–75% of that work gives 25–30 ms total. Avoid assuming a framework rewrite helps. |
| Add versioned declarative layout (JSON and CSS tokens) over the same renderer | Agent generates safer, reviewable changes. Validate and swap atomically, preserve focus, drag, expanded folders and Undo. Use ID-based changes. | If full reload spends 100 ms rebuilding UI, and a patch retains 70–90% of that work, that phase becomes 10–30 ms. Watcher, validation, paint and native geometry costs are additional. |
| Rust native chrome with Slint, or Qt Quick/QML as non-Rust comparison | Decouple browser controls from HTML shell, potentially smoother chrome and more predictable composition. Slint supports runtime hot reload. | If DOM layout/paint is 10–20 ms of a 40 ms interaction, even halving that stage gives 30–35 ms total. New theme/editor contract, IME/a11y, composition and licensing need proof. Not a drop-in replacement for CSS. |

The current shell rebuilds tab DOM from a full state payload in `src/shell/shell.js`, reads native view bounds via `getBoundingClientRect()`, and feeds that rectangle back over IPC. A web content view can cover shell overlays. Profile these as separate costs. Start by keeping tab identities stable, batching geometry reads/writes, discarding stale replies, updating only changed regions, deferring cold tooling, virtualizing large visible lists when justified, and keeping layout animation to compositor-friendly properties where possible. Do not weaken private mode or exclude rendering work from measurements.

## A/B and promotion gates

1. Establish controlled snapshots of one and six identical tabs, 50 logical tabs with a sleeping policy, 5,000 bookmarks with nested folders, terminal on/off, 1x/2x pixel density, and layout revisions from disk. Record at least 10 cold starts and 30 interactive repetitions per point, medians and p95. Same machine, profile fixture, browser content, flags, window sizes and release builds. Keep current `npm run measure` as smoke, add a reproducible local workload and compare memory with PSS/physical footprint where available. Do not mix metrics across OSes.
2. Measure launch to interactive chrome, first key to painted result, tab-switch and sidebar geometry to painted frame, frames over 16.7 ms at 60 Hz during resize/drag, file save to visible layout, foreground/idle CPU and memory, and package bytes. Suggested targets, not measured: p95 ≤ 50 ms for local switch/palette, CSS/layout save to apply ≤ 200 ms p95 after the write (excluding agent generation), and ≤ 16.7 ms frame budget at 60 Hz. Keep last good layout and measure with the window visible. Speedometer 3.1 tests site responsiveness separately, not browser chrome.
3. Thin CEF prototype: shell + two web views, separate persistent profiles and ephemeral private space, split and viewport resizing, IPC bridge with sender/origin binding, popup/download/permission fixtures and crash recovery. No real profile, no scope expansion, no alternate engine switch. Compare the same shell and Chromium revision as close as feasible. Suggested promotion threshold: ≥20% better p95 on the specific bottleneck or ≥15% less application memory in matched workloads, plus no material regression to other goals.
4. Require parity before replacing the app: navigation, restore/pin/sleep, split, profiles/cookies/privacy, site permissions, password vault/OS keychain, downloads, find/print, imports/bookmarks, plugins/boosts, PTY, agents, custom layout live reload and Undo, default-browser integration, updates including rollback, accessibility/IME, signed build or OS launch behavior as applicable. Validate real site workflows on each OS, especially login, camera, WebRTC, passkeys and the supported codecs. Existing unverified features remain unverified, not promises. Copy and migrate a synthetic profile next; never point two engines at the same live profile.

## Recommendation

First audit and remove the unused bundled Copilot runtime if the CLI is the only user-facing integration. Freeze the host-to-shell contract incrementally so one UI can run in Electron and a Rust + CEF prototype. Keep the HTML/CSS customization path and build a native or declarative alternative only if traces establish that the shell itself is the limiting cost. Do not rewrite the engine or change production based on size of a demo.

## Primary references

- [Electron performance](https://www.electronjs.org/docs/latest/tutorial/performance)
- [CEF](https://github.com/chromiumembedded/cef), [sandbox setup](https://github.com/chromiumembedded/cef/blob/master/docs/sandbox_setup.md), [CEF Rust bindings](https://github.com/tauri-apps/cef-rs)
- [Chromium process model and site isolation](https://chromium.googlesource.com/chromium/src/+/main/docs/process_model_and_site_isolation.md)
- [Tauri 2 architecture](https://v2.tauri.app/concept/architecture/), [Tauri 3 alpha runtimes](https://v3.tauri.app/develop/webview-runtime/)
- [Servo](https://servo.org/), [Ladybird alpha](https://ladybird.org/posts/alpha/)
- [Slint live preview](https://docs.slint.dev/latest/docs/slint/guide/tooling/live-preview/), [Qt Quick scene graph](https://doc.qt.io/qt-6/qtquick-visualcanvas-scenegraph.html)
- [Speedometer 3.1](https://browserbench.org/Speedometer3.1/)
