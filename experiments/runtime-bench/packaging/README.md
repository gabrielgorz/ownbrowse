# Ownbrowse Runtime Bench Experiment

These short-lived GitHub Actions artifacts package the Rust command-line
benchmark only. They contain no Electron, CEF, Servo, profiles or stable
Ownbrowse release files. The workflow is manually dispatched and does not
create a GitHub Release or register with the stable updater. Packages are
not signed for distribution or notarized.

From the extracted artifact directory, verify the files with
`shasum -a 256 -c SHA256SUMS` on macOS or `sha256sum -c SHA256SUMS` on Linux.
On Windows, use `Get-FileHash *.exe, README.md -Algorithm SHA256` in PowerShell
and compare the results against `SHA256SUMS`. These checks detect corruption,
not publisher identity.

- **macOS arm64** — Mount the DMG and copy the CLI to an experiment directory.
  Run it from Terminal.
- **Windows x64** — The NSIS installer writes to
  `%LOCALAPPDATA%\OwnbrowseRuntimeBenchExperiment` by default without admin
  access. Run the CLI from a terminal. Run `Uninstall.exe` in that folder to
  remove the installed files.
- **Linux x64** — Install the DEB with `sudo apt install ./<file>.deb`, or
  `chmod +x` the AppImage and run it directly. If FUSE is unavailable, run the
  AppImage with `--appimage-extract-and-run`. The Linux build targets the
  Ubuntu 22.04 system library baseline, not all Linux distributions.

## Proposed CEF and Servo companion artifacts

1. Ship optional engine archives for verified OS and architecture pairs only.
   Pin upstream versions and hashes, retain required libraries, helpers and
   resources in their upstream layout, and check redistribution terms and
   include notices before shipping.
2. Stage each engine in its own experiment-only versioned directory and pass
   the verified executable path explicitly to the harness. Do not search
   PATH, auto-discover an installed browser or fetch engines at runtime.
3. Require engine-specific launch arguments that enforce fresh scratch profiles
   and fail closed where isolation cannot be verified. Use synthetic local
   content. Confirm child processes are gone before removing only that run's
   scratch files. Never import, copy or reuse existing profiles.
4. Verify launch, fixture rendering, shutdown and isolation on each supported
   target. Report unsupported combinations and count engine and harness bytes
   in any combined size measurement. A runnable engine does not establish
   browser, site compatibility or security parity.
