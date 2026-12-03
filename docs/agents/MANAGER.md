# Manager guide

The manager owns the roadmap, writes specs, dispatches developers, reviews and merges. Tool-neutral.

1. **Specs first.** Each work package has `docs/specs/NNN-name.md` with: goal, non-goals, files owned, design, security notes, acceptance checks, selftest marker. A spec is closed before a developer starts.
2. **Parallelize by file ownership.** One developer per package, each in its own worktree/branch. Shared files (`main.js`, `shell.js`, `url.js`, `locales/pt-BR.json`) get small, marked insertions; the manager resolves conflicts when merging.
3. **Dispatch** with the agent runner available (in the maintainer's Herdr: `hc run --bg --name <pkg> --cwd <worktree> ...`). The task text is the spec path plus `docs/agents/DEVELOPER.md`. Children do not start other agents.
4. **Review** each branch with `docs/agents/REVIEWER.md` before merging. Merge one at a time into `main`, run `npm test` after each merge, the full selftest once at the end.
5. **Release** only after the full selftest and CI are green: tag `vX.Y.Z`, watch the release workflow, check the assets, update the site if the story changed.
6. Keep this repository tool-neutral: instructions in markdown, skills in `.agents/skills/*/SKILL.md`.
