# Customizing Ownbrowse CEF

This directory is the CEF agent workspace. Put personal instructions in `my-instructions.md`. The browser regenerates this guide, the schemas and the reference at startup. Use the Settings gear to open the directory, clone the interface, restore defaults or undo a restore.

- Edit `style.css` to change the factory interface. Only local CSS is accepted. The user sheet follows plugin styles.
- Edit `settings.json` for theme, tab layout, language, search URL or spellcheck. See `schema/settings.schema.json`. The factory settings UI owns security preferences.
- Edit `keys.json` as a complete accelerator-to-action map. See `schema/keys.schema.json` for action IDs and `reference/keys.json` for defaults. Removing a binding unbinds it. Use CommandOrControl for a portable shortcut. A malformed table keeps the last working bindings. Control+Alt+Shift+Escape always opens factory recovery.
- Clone through Settings or request a clone in the agent dialog. Edit `interface/index.html`, `shell.js`, `style.css` and `interface.json`. Compare with `reference/interface/`. Keep the nav.js script tag before your script. The clone runs on its own local origin. See `reference/nav-api.md`. Factory controls handle agent commands, terminal, vault and permission decisions.
- Propose site CSS in `boosts.json`. Example: `[{"name":"Reading","sites":["example.test"],"css":"article { line-height: 1.6 }"}]`. To apply, open the site in a regular tab, open Site styles in Settings, review the CSS and approve for that exact origin. Revocation is available in the same panel.
- Terminal proposals belong in `terminals.json`. Command review happens in the factory terminal controls.

Keep edits inside this folder. Browser data, credentials, session state, snapshots and sealed approvals are managed outside it.
