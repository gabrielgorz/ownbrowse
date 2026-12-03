---
name: ownbrowse-spec
description: Write a closed work-package spec for Ownbrowse (goal, non-goals, files owned, design, security, acceptance, selftest marker) before any developer starts.
---
# Write a spec

Copy the shape of any file in `docs/specs/`. A spec is closed only when it has: **Goal**, **Non-goals**, **Files** (new files, and the shared files that get small insertions), **Design**, **Security checks**, **Acceptance** (what a test proves), and the **selftest marker** (`// [selftest:<area>]`, add the marker to `src/main/main.js` first, in its own place, so branches do not collide). Ask the maintainer anything that would change the work; do not guess. Number it `NNN-name.md`, update the board, commit.
