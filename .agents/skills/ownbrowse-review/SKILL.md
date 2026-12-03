---
name: ownbrowse-review
description: Review an Ownbrowse branch against its spec and the trust-boundary checklist, read-only, and report findings by severity.
---
# Review a branch

Follow `docs/agents/REVIEWER.md`. Read the spec, `git diff main...<branch>`, run `npm test` and the targeted checks from the report. Try the hostile cases the spec lists. Report Blocking / Should fix / Notes with `file:line`; do not edit.
