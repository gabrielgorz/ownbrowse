# Full-installer updates

The installed Rust host supplies its compiled version and operating system to the bundled Node helper. Its packaged `channel.json` selects the release source. The trusted shell receives status, version, release notes URL and the installer filename. Downloaded bytes and filesystem paths stay in the host.

## Stable channel

The regular browser checks the latest public GitHub Release for `gabrielgorz/ownbrowse`. A canonical `vX.Y.Z` tag, the four production installers, four target-specific CEF manifests and `SHA256SUMS.txt` are required. The website uses the same release selection. A Linux AppImage selects the next AppImage. A Debian installation selects the next DEB.

The host schedules a metadata check once per day in a regular tab. The timestamp and dismissed version live in the dedicated CEF profile. Settings offers a daily-check opt-out and a manual check. Private tabs and private spaces suppress the banner and update operations.

The banner offers release notes, dismissal and a download. On an explicit download the host checks the release again, compares the approved manifest, verifies format, exact size and SHA-256, then saves the installer under the profile's `updates` directory. Opening it requires a second action. The host rechecks the saved bytes before handing a private copy to macOS or Windows. Linux opens the containing directory for manual installation.

| Platform | Installer for 0.3.0 | CEF manifest |
| --- | --- | --- |
| Apple silicon | `Ownbrowse-0.3.0-mac-arm64.dmg` | `ownbrowse-cef-darwin-arm64-dmg.json` |
| Windows x64 | `Ownbrowse-0.3.0-win-x64.exe` | `ownbrowse-cef-win32-x64-exe.json` |
| Debian amd64 | `Ownbrowse-0.3.0-linux-amd64.deb` | `ownbrowse-cef-linux-x64-deb.json` |
| Linux x86_64 AppImage | `Ownbrowse-0.3.0-linux-x86_64.AppImage` | `ownbrowse-cef-linux-x64-AppImage.json` |

The SHA-256 list covers all eight files. Ownbrowse v0.2.22 recognizes these installer names and reads the common checksum list when updating through its full-installer flow.

## Experimental channel

Experimental packages look through the 30 most recent releases for the greatest newer `experimental-rust-cef-X.Y.Z` tag. They use `ownbrowse-rust-cef-experiment-<platform>-<arch>.<type>` assets and adjacent `<filename>.json` manifests. Building experimental CI artifacts does not publish a release.

## Verification

Both channels construct URLs from the repository and validated filenames. They permit one HTTPS redirect to the GitHub release CDN and cap package downloads at 512 MiB. Manifests contain exactly `version`, `platform`, `arch`, `type`, `file`, `size` and `sha256`. The NSIS PE stub can be x86 with an x64 payload. The Windows installer test compares the installed CEF files against staging.

Run `node --test experiments/rust-cef/updates/*.test.cjs` from the project root. To exercise an actual installer with the loopback server, set `OWNBROWSE_STABLE_TEST_DIR` to its output directory and `OWNBROWSE_PACKAGE_TARGET` to `macos-arm64`, `windows-x64` or `linux-x64`. The other targets use synthetic fixtures. The system handoff test records the platform command without opening an installer.
