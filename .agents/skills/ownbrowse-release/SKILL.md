---
name: ownbrowse-release
description: Cut an Ownbrowse release: full selftest, CI green, tag, watch the release workflow, check assets, update the site if needed.
---
# Release

1. `main` is merged, `npm test` and the full selftest pass once, CI is green on the three systems.
2. Bump `version` in `package.json`, update the README/site if the story changed, commit.
3. `git tag -a vX.Y.Z -m "..."` and push the tag; the `release` workflow builds the installers and creates the GitHub Release. Watch it; check the assets and `SHA256SUMS.txt`.
4. The update check reads `releases/latest`: confirm the new version is announced to the previous one.
5. Say honestly what was not tested (installers on Windows/Linux machines, unsigned warnings).
