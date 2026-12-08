# Rust CEF full-package updates

## Host contract

Use `source.cjs` from trusted host code running Node 22 or newer. The UI does
not get network access or receive package bytes.

1. Call `checkUpdate({ target: { platform, arch }, current })` with the running
   application's target and version. It returns a frozen manifest object or
   `null` if no newer package is listed. Invalid responses and network failures
   reject the promise. No package is downloaded at this step.
2. Keep that exact object in host memory. Send only presentation fields such
   as `version` to the UI. After explicit consent, call
   `downloadUpdate(candidate)` in the same Node process. A copied object or
   candidate sent from the UI is not accepted.
3. The promise returns a verified Buffer or rejects. This module never writes
   the package to disk or executes it. If the host offers a handoff, use a
   private temporary directory and keep installation an explicit OS action.

The client uses the 30 most recent GitHub Releases for
`gabrielgorz/ownbrowse`, choosing the greatest newer canonical
`experimental-rust-cef-<version>` tag with assets for the target. It ignores
drafts, prereleases and stable Electron tags. It constructs the repository
asset URLs itself and accepts at most one HTTPS redirect to GitHub's release
CDN. Package downloads are capped at 512 MiB, with exact length and SHA-256
checked before returning the bytes.

## Release asset contract

The experimental packaging workflow generates `<package filename>.json`
alongside each package and includes it in the CI artifact. It does not create
a GitHub Release. To make an update discoverable, a maintainer must attach the
package and its matching JSON as separate assets to the same public,
non-draft, non-prerelease GitHub Release tagged
`experimental-rust-cef-<Cargo version>`. The Actions artifact ZIP is not an
update package.

With the prefix `ownbrowse-rust-cef-experiment-`:

| Target | Asset suffix |
| --- | --- |
| darwin/arm64 | `macos-arm64.dmg` |
| win32/x64 | `windows-x64.exe` |
| linux/x64 | `linux-x64.deb` (preferred), `linux-x64.AppImage` |

The JSON has exactly `{ version, platform, arch, type, file, size, sha256 }`.
Versions use three canonical decimal components of up to nine digits each.
Size is a positive integer in bytes and SHA-256 is lowercase hexadecimal.
Release asset names must be unique and metadata sizes must match.

The Windows package is the per-user installer built by
`packaging/experiment.nsi`. The outer PE stub may be x86 even though the
payload is x64. The verifier checks the PE stub and NSIS firstheader. The
Windows workflow independently checks the x64 CEF bootstrap, compares staged
files with the installed payload and exercises install and uninstall in CI.
A PE/NSIS header does not prove the payload is x64 or belongs to Ownbrowse.

`rules.cjs` also exposes the offline `selectUpdate({ release, manifest, target,
current })` and `verifyCandidate({ release, manifest, target, current, bytes })`
for existing callers. The offline rules recognize ZIP, but the release source
does not advertise it. Format markers and SHA-256 detect mix-ups and
corruption. They do not authenticate the publisher or certify installer
contents.

Run `node --test experiments/rust-cef/updates/*.test.cjs` from the repo root.
The loopback fixture serves release metadata, a manifest and package bytes
without accessing a browser profile or making a live GitHub request. Windows
CI also runs the fixture with the real generated NSIS package and manifest.

The desktop host resolves Node 22+ from an absolute directory on PATH.
Set `OWNBROWSE_CEF_UPDATE_NODE` to an absolute executable if the desktop
session does not expose Node on PATH. The installer does not bundle Node.
The built-in interface downloads after consent but does not launch the
installer. Downloads go to the `updates` directory of the dedicated CEF
data profile.

After the verified download, **Open installer folder** opens only the CEF
profile's update directory in the system file manager. It does not open or
execute an installer, and the shell cannot supply a path for this action.
