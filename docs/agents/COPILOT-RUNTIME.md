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

## Installed CLI flow

The packaged SDK probe is retained for compatibility. The browser's shared AI agent
flow no longer uses the SDK token preview. Select **Settings → AI agent → GitHub
Copilot CLI (experimental)** after installing and signing in to Copilot CLI. Use
**Ask the agent** from the + palette. Ownbrowse starts the executable without a
shell, pipes the prompt to stdin, and does not ask for or pass a PAT. On macOS
and Linux, when discovery falls back to the login shell, the CLI inherits the
PATH returned by that shell so npm wrappers can find Node. When it is found on
the app PATH, an npm wrapper needs Node on that same PATH.

See the [CLI command reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference)
and [CLI path permissions](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/configure-copilot-cli).
The tool allowlist and path policy do not isolate the executable or guarantee
that user/managed hooks and configured MCP servers are disabled. Session syncing
is disabled, but local CLI state and network access to the model service remain.
Undo covers only the shared customization snapshot.

Run `electron . --test --test-copilot` for the shared settings, approval, stdin,
diff and Undo fixture. It uses no account or real browser data. The official CLI
1.0.121 reached the expected unauthenticated error in a separate synthetic-home
smoke. No authenticated turn, model tool call or Windows execution was tested.
