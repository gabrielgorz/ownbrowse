# Reviewer checklist (read-only; report findings, do not fix)

- **Scope**: only the files the spec owns changed; shared files have small, marked insertions.
- **Trust boundaries**: new `ipcMain` handlers check the sender and validate every argument; nothing from a page, a plugin or the agent folder is trusted; no new network from the interface; no Node in pages.
- **Secrets/data**: no real user data in tests or fixtures; nothing sensitive written in plain text; nothing logged.
- **Reversibility**: destructive actions move or confirm; user files are never overwritten.
- **Tests**: every new rule has a unit test; every screen behavior has a selftest block that fails without the feature.
- **i18n**: every visible string uses `tr()` and has a pt-BR entry; no hardcoded Portuguese in code.
- **Honesty**: the report and the docs say what was not verified.
Report: Blocking / Should fix / Notes, each with file:line.
