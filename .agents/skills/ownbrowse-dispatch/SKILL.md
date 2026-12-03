---
name: ownbrowse-dispatch
description: Open one developer per work package in parallel, each in its own git worktree, using whatever agent runner is available (Herdr `hc` in the maintainer's setup), and collect their reports.
---
# Dispatch developers

1. Spec closed? Marker in `main.js`? Branch based on current `main`?
2. For each package: `git worktree add ../ownbrowse-wt/<name> -b feat/<name>` then link `node_modules` (`ln -s <repo>/node_modules <worktree>/node_modules`).
3. Start the agent with the task: "Read `docs/agents/DEVELOPER.md` and `docs/specs/<spec>.md` and implement it. Branch `feat/<name>`. Do not start other agents. Do not push. Run the full selftest only once at the end. Report to <channel> when done or stuck."
   - Maintainer's Herdr: `hc run --bg --name <name> --cwd <worktree> -- /bin/zsh -lic '"$@"' /bin/zsh claude "<task>"` (the login shell finds the CLI); wait with `hc wait --children`; read reports; `hc kill` + `hc rm` when done.
   - Any other runner: any interactive agent started in the worktree with the same task text works.
4. Review each branch (`ownbrowse-review`), merge one at a time into `main`, `npm test` after each, full selftest once at the end, push, watch CI.
