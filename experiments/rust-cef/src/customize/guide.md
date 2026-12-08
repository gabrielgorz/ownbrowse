# Customizing Ownbrowse CEF

This directory is the CEF agent workspace. Put personal instructions in `my-instructions.md`. The browser regenerates this guide, the schemas and the reference at startup. Use the Settings gear to open the directory, clone the interface, restore defaults or undo a restore.

- Edit `style.css` to change the factory interface. Only local CSS is accepted. The user sheet follows plugin styles.
- Edit `settings.json` for theme, tab layout, language, search URL, spellcheck, update checks and tab lifecycle settings. See `schema/settings.schema.json`. The factory settings UI owns security preferences.
- Set `theme` to `"dark"`, `"light"` or `"system"`. Sites receive the same preference through CSS and a first-request color-scheme hint on HTTPS and loopback.
- Set `home` to an HTTP(S) URL for the New Tab button. Startup and the Welcome command are local, and private new tabs stay blank.
- Add up to eight `quick_links` to the sidebar as `[{"title":"Example","url":"https://example.test"}]`. Titles must be nonblank and at most 40 characters. Home and quick link URLs must be at most 2048 characters and must not contain credentials. Quick links are not shown in private spaces.
- Choose `favorites_view` as `"icons"` or `"list"` for pinned tabs. Use `show_logo` to show or hide the sidebar mark. For a custom mark, put `logo.svg` or `logo.png` (up to 512 KiB) here and use **Reload files**.
- On Windows and Linux choose `title_bar` as `"native"` or `"custom"`, then restart. On macOS the window buttons are integrated.
- In `user_agent`, use an empty string for the Chromium identity or 20–300 printable ASCII characters for a custom identity. The new identity applies to newly opened tabs and changes the HTTP User-Agent and navigator.userAgent. JavaScript can still inspect Chromium-specific capabilities.
- Edit `keys.json` as a complete accelerator-to-action map. See `schema/keys.schema.json` for action IDs and `reference/keys.json` for defaults. Removing a binding unbinds it. Use CommandOrControl for a portable shortcut. A malformed table keeps the last working bindings. Control+Alt+Shift+Escape always opens factory recovery.
- Clone through Settings or request a clone in the agent dialog. Edit `interface/index.html`, `shell.js`, `style.css` and `interface.json`. Compare with `reference/interface/`. Keep the nav.js script tag before your script. The clone runs on its own local origin. See `reference/nav-api.md`. Factory controls handle agent commands, terminal, vault and permission decisions.
- Propose site CSS in `boosts.json`. Example: `[{"name":"Reading","sites":["example.test"],"css":"article { line-height: 1.6 }"}]`. In automatic mode, valid CSS applies to matching normal sites. Site styles in Settings lets the user turn a proposal off. When approval is required, the user reviews the CSS and approves the exact origin. Revocation is available in the same panel.
- Terminal proposals belong in `terminals.json`. Command review happens in the factory terminal controls.

Keep edits inside this folder. Browser data, credentials, session state, snapshots and sealed approvals are managed outside it.
