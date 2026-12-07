# Local declarative plugin review

Run the synthetic fixture with `node --test experiments/rust-cef/plugins/review.test.cjs` from the repository root.

`reviewLocal(absoluteFolder)` returns the cleaned manifest, warnings, permission risk level and SHA-256 fingerprints for every file, including the raw manifest. `acceptLocal(absoluteFolder, { hash })` takes the hash approved by a trusted caller after review and refuses different content. The accepted snapshot provides copies of declared assets and an explicit allowlist for the existing command bridge operations. It never executes assets or writes anything. No CEF integration or approval persistence exists here.

Use a canonical folder path in caller-controlled staging. Symlinks and hard-linked files are refused. Node's path-based traversal is not an atomic snapshot against concurrent directory replacement. A future host must stage the source privately, keep approvals on the trusted side, and give isolated contexts only the accepted bytes and mediated operations, never this module or the source path.
