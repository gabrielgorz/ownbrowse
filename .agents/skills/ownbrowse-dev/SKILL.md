---
name: ownbrowse-dev
description: Implement one Ownbrowse work package from its spec, in an own worktree and branch, with the project's security and test rules.
---
# Implement a spec

Follow `docs/agents/DEVELOPER.md` exactly. In short: own worktree and branch, only the files the spec owns, never read real user data, `tr()` for every visible text, pure rules in a plain `*.js` with unit tests, one selftest block at your marker, targeted checks while working and the **full selftest once at the end**, commit on your branch, never push, report branch + what you verified + what you did not.
