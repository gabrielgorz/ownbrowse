# Arc import

Select a local file via **Import from another browser…**. Arc Markdown exports and
unrecognized sidebar JSON layouts retain the existing links-to-bookmarks fallback.
They do not restore spaces, tabs or settings.

For structured migration, Ownbrowse accepts this normalized JSON format, tested
with synthetic data. It is not a native Arc export format.

```json
{
  "format": "ownbrowse-arc-v1",
  "spaces": [
    { "name": "Work", "tabs": [
      { "url": "https://example.test/docs", "title": "Docs", "pinned": true },
      { "url": "https://example.test/tasks", "title": "Tasks", "pinned": false }
    ] }
  ],
  "favorites": [{ "url": "https://example.test/", "title": "Start", "folder": "Work" }],
  "preferences": { "theme": "dark", "spellcheck": true }
}
```

Spaces append in input order. Tab order is preserved inside the pinned and
unpinned groups. Local tabs, spaces and bookmarks remain in place. The
preference checkbox replaces only the listed keys. Open tabs require tab
restoration to be enabled, and preferences require leaving factory mode.
Passwords, cookies, tokens and sessions are not read as importable records.
