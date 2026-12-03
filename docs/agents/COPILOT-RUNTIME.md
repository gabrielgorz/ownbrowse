# Copilot runtime preflight (spec 009)

The preflight does not open Ownbrowse's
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
marks this release for installer-only delivery. The release job on the integration
branch skips both the code manifest and the tarball when that flag is false. An old app already
offers the full installer when those assets are absent. Keep the actual
Electron version; changing metadata cannot deliver missing native modules.

## Authentication and remaining work

GitHub documents explicit SDK tokens, including a fine-grained PAT
(`github_pat_`). A PAT must belong to the user's personal account, not an
organization, and have the **Copilot Requests** account permission. The SDK
also lists OAuth user tokens (`gho_`, `ghu_`), but this change does not acquire
or use them. Classic PATs (`ghp_`) are unsupported. The SDK requires Copilot
entitlement for user-token requests. See [SDK authentication](https://docs.github.com/en/copilot/how-tos/copilot-sdk/auth/authenticate)
and [GitHub's fine-grained PAT requirements](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli).
CLI setup is not needed to pass an explicit token.

In the built-in interface, open **Settings → GitHub Copilot (experimental) →
GitHub token…**. Save a personal fine-grained PAT in the masked dialog, or use
**Forget token**. Re-enter it after quitting. In the + palette, type a
customization request and explicitly choose **GitHub Copilot (experimental)**.
The request text is sent to GitHub. The flow does not send browser data,
configuration contents, or the PAT in the prompt.

The pinned Node SDK uses client-level `github.token` with
`github.useLoggedInUser: false`. The SDK passes it in its private, volatile
in-process FFI host configuration snapshot, not in `process.env`, subprocess
arguments, or a spawned CLI. The app does not store it on disk, echo it into
the interface, or send it to the model. The masked dialog has a separate
sandboxed renderer and only a write-only credential IPC. No ambient
credentials, model API key or fallback provider is configured. The runtime
starts with an empty host environment apart from the packaged binary path
and SDK-provided settings. That snapshot behavior depends on SDK 2.0.7 and
must be rechecked on upgrade.

The provider explicitly enables built-in Copilot API (CAPI) with GPT-4.1
and no BYOK providers. It checks that zero tools are registered and denies
all permission requests. A rejected credential, missing entitlement or
model access, or a connection failure is reported without SDK error details.
Cancellation discards the pending result, not an already sent GitHub request.

## Offline verification

Run `node --test test/copilot-provider.test.mjs` for the provider wiring
fixture and `electron . --test --test-copilot` for the isolated token dialog
and review flow, with a fresh temporary home and no inherited credentials.
The fixture substitutes offline responses and inspects the pinned SDK's
FFI host configuration. It does not start an authenticated native runtime.
No eligible real account or remote model turn was exercised. Entitlement,
model availability and native post-authentication behavior are unverified.

The host accepts a bounded one-file edit: hex colors for named CSS variables,
visual settings only, or validated shortcut bindings. It shows review text,
applies only on confirmation, and keeps the most recent preimage in memory for
Undo while the app is open. Apply and Undo check the current bytes before an
atomic replacement. An external writer can still race the final check and rename;
the filesystem does not provide compare-and-swap here. No test response sees
local file contents, and no test talks to Copilot.

Primary references: [SDK in-process runtime](https://github.com/microsoft/copilot-sdk/blob/main/docs/setup/in-process-runtime.md),
[SDK bundled runtime](https://github.com/microsoft/copilot-sdk/blob/main/docs/setup/bundled-cli.md),
and the published 2.0.7 `dist/client.js`, `dist/runtimeArtifacts.js` and
`dist/generated/rpc.d.ts`.
