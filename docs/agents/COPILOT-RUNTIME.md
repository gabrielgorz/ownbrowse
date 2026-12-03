# Copilot runtime preflight (spec 009)

The provider is not exposed in Settings. The preflight does not open Ownbrowse's
browser profile, authenticate, make model requests, or install or start Copilot CLI.

With a clean temporary home and environment, run `electron . --probe-copilot`
or run the packaged binary with `--probe-copilot`. The probe starts the pinned
SDK 2.0.7 in-process, initializes the restricted tool set, and checks that it is
empty. A second session checks that metadata does report a registered synthetic
tool when explicitly allowed. Neither session sends a prompt. This checks tool
registration, not permission handling during an authenticated model turn.

## Packaging

On macOS arm64 (Electron 45.5.0, Node 24.22.3), the unpacked dev app started
successfully. The packaged app without an explicit physical path failed with
`ENOTDIR` at the SDK's `chmodSync`, even with the platform package marked
`asarUnpack`: the SDK resolved the wrapper through the virtual ASAR path.
Using the real wrapper path under `app.asar.unpacked` fixes the probe. In
`forInProcess()`, SDK 2.0.7 uses `COPILOT_CLI_PATH` only as a path anchor for
the adjacent `runtime.node`; it does not spawn the wrapper. Koffi's native
binding and the SDK platform package are unpacked. The probe sets the path in
its own invocation, not during normal browser startup.

The npm registry publishes corresponding Windows and Linux packages, and the
packaging rules name the Windows `.exe` and Linux glibc/musl variants. Native
launch, signing, and ASAR packaging were not exercised on Windows or Linux.
The platform package itself is about 244 MB unpacked on macOS arm64 and 222 MB
on Windows and Linux x64. Recheck installer size before publishing.

The code-only pack includes no SDK binaries. `ownbrowse.codeUpdate: false`
marks this release for installer-only delivery. The release job must omit both
the code manifest and the tarball (maintained separately). An old app already
offers the full installer when those assets are absent. Keep the actual
Electron version; changing metadata cannot deliver missing native modules.

## Authentication and remaining work

The SDK's `github.useLoggedInUser: true` can fall back to GitHub CLI auth, so do
not use it for a CLI-free flow. The packaged-path fix still uses FFI. For login,
use the SDK's GitHub.com browser OAuth flow with automatic login off. A clean
unpacked probe returned an `open-url` step on `https://github.com`; it was
cancelled without opening the URL or using credentials. Explicit
`selectAccount` returned “This login provider does not support identity
selection.” The SDK's empty mode also sets `COPILOT_DISABLE_KEYTAR=1`; do not
silently approve plaintext storage. Verify secure login and eligibility before
a real turn, and test the review/apply/undo path separately with fake responses.
No proposal or provider UI is included here.

Primary references: [SDK in-process runtime](https://github.com/microsoft/copilot-sdk/blob/main/docs/setup/in-process-runtime.md),
[SDK bundled runtime](https://github.com/microsoft/copilot-sdk/blob/main/docs/setup/bundled-cli.md),
and the published 2.0.7 `dist/client.js`, `dist/runtimeArtifacts.js` and
`dist/generated/rpc.d.ts`.
