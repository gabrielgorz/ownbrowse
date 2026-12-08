# Local plugins in the CEF host

Open Settings → Local plugins → Choose plugin folder. The native dialog starts
in the packaged examples directory when available. Review the ID, version,
permissions, size and SHA-256 fingerprint, then approve or cancel. Select an
updated folder again to review its new contents. The current installation stays
active until the new snapshot is approved.

The Rust host reads a bounded snapshot once, keeps the pending bytes in memory
and stores approved bundles in the dedicated CEF profile under
`approved-plugins/`. Each record binds all filenames and contents to a SHA-256
hash authenticated with the profile's private `plugin-seal-key`. Restart checks
both the seal and the hash. Revocation removes the record and closes the active
panel and command for that plugin. See [the execution contract](execution-contract.md).

Themes apply to the shell. Panels and commands are available in Local plugins
and the command bar. Plugins run in normal tabs/spaces only. Each panel and
each command invocation has a separate ephemeral CEF request context. The
host currently supports installing up to 32 local folders. Each can contain
up to 200 files totaling 5 MiB. Installation and execution use Rust and CEF.

Run the native two-launch fixture on macOS with the staged app. It uses a
temporary profile and a loopback server. macOS must allow System Events to
operate the native picker.

```sh
python3 experiments/rust-cef/tests/macos-plugins.py /path/to/ownbrowse-cef.app
```

The companion Node reviewer and exporter are for comparing the baseline
manifest and hash format in private staging. Its tests run with
`node --test experiments/rust-cef/plugins/review.test.cjs`.
