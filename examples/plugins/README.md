# How to write a plugin

A plugin is **a folder** (or a git repository) with a `plugin.json` at its root. The plugins next to this file are templates: copy one and change it.

- `theme-graphite/`: CSS only. Permission `interface.style`.
- `web-shortcuts/`: commands in the command bar. Permissions `commands`, `tabs.read`, `tabs.control`.
- `clock-panel/`: a panel, an `.html` page of the plugin in an isolated tab (no network, no access to the browser). Permission `panels`.

Rules:

1. Declare **only** the permissions it needs. The person reads each one before installing.
2. The code runs **with no network, no files and no Node**. Only `plugin.onCommand`, `plugin.message`, `plugin.tabs.active/open/navigate` exist.
3. It cannot be installed without the person's review (with the approval lock on), and **changing a file after approval turns the plugin off** until they review again.
4. To see what the person will see, without installing anything: `ownbrowse --review-plugin <folder or git https>`.
5. To share it: a public git repository. The person installs by pasting the `https` address in the command bar ("Install plugin…").

The full guide (manifest format, permissions table, API) is in `AGENTS.md`, in the configuration folder.
