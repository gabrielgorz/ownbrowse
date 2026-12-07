# Offline Electron favorites snapshot

Run with Python 3.9+ on macOS or Linux. Select a stable local source directory
containing an Ownbrowse Electron v2 `bookmarks.json` and an unused destination
directory outside it. Use real path components, not symlinks. The destination's
parent must already exist. Keep both locations under your control and don't
move or replace them while importing.

```sh
python3 experiments/rust-cef/migration/import_bookmarks.py /path/to/electron-data /path/to/new-snapshot
```

The importer opens only `bookmarks.json` for reading. It preserves bookmark
and folder records, including nesting, titles, icons and ordering, in a new
private `favorites.json` snapshot. It rejects unsupported input as a whole,
including legacy formats, files over 16 MiB, non-HTTP(S) URLs and URLs with
userinfo. It never opens a URL. Bookmark URLs and titles can themselves
contain sensitive information, including secrets in URL queries or paths,
so keep the snapshot private. There is no profile discovery, Chromium
copy, session, history, vault, credential store, plugin or script import.
The snapshot is not a CEF runtime profile. The experimental host can read it
through the explicitly set `OWNBROWSE_CEF_FAVORITES` environment variable,
which must point to a stable regular file in a directory you control. On macOS,
launch the app binary directly to pass this variable.

```sh
OWNBROWSE_CEF_FAVORITES=/absolute/path/to/new-snapshot/favorites.json \
  /path/to/ownbrowse-cef.app/Contents/MacOS/ownbrowse-cef
```

Open **Favorites** to browse imported folders and links. To enable title and
icon editing, also set `OWNBROWSE_CEF_FAVORITES_COPY_DIR` to an existing private
directory dedicated to this experiment. Only one running instance should
edit that copy. The app reads and writes `favorites-edited.json` there, not
the snapshot or the original. Without this setting the favorites remain
read-only. The host rejects a snapshot if any URL fails its navigation policy,
which includes a 4,096-byte URL limit.

To import saved spaces and ordinary and pinned tabs, run the session importer
with Node installed and a separate new destination directory. Set
`OWNBROWSE_CEF_SESSION` to the resulting `session.json`.

```sh
python3 -B experiments/rust-cef/migration/import_session.py /path/to/electron-data /path/to/new-session
```

The **Saved spaces** panel opens links on demand in the chosen CEF view.
It does not restore Electron cookies, private tabs, or browsing contexts, and
it does not automatically navigate to saved pages.

An existing destination is never reused. If a filesystem write fails after
the new directory was created, inspect it before removing it or retry with
a different unused path.

## Returning to Electron

Reuse the unchanged source directory. No reverse conversion or merge is
needed. In the synthetic fixture, abandoning the snapshot after edits
discards the new `/new` bookmark, restores the `/keep` title from
`After` to `Before`, brings back the deleted `/remove` bookmark, and
restores the folder name from `Renamed` to `Reading`. The source's bytes
match exactly, and the Electron bookmark parser returns the same tree.
Any destination-only edits must be reapplied manually if
you want them in Electron.

Run the repository tests with Python and Node installed.

```sh
python3 -B -m unittest discover -s experiments/rust-cef/migration -v
```

## Offline Electron session snapshot

With Python 3.9+ and Node.js installed, select an explicit Electron data
directory containing `state.json` and an unused destination directory outside
it. The same stable-path and no-symlink rules above apply.

```sh
python3 -B experiments/rust-cef/migration/import_session.py /path/to/electron-data /path/to/new-session
```

This creates a private `session.json` with format `ownbrowse-cef-session-v1`.
It preserves public spaces, their order and active space, and the titles, order
and original HTTP(S) URLs of their pins and open tabs. Version 1 (including
unversioned state) has no open tabs. The snapshot uses the Electron bounds
of 20 spaces, 100 pins per space and 200 open tabs in total. If the active
space is excluded, the first retained space is selected.

Private spaces, invalid or non-web addresses, userinfo, favicons and
non-session fields are excluded. The Electron Welcome pin and
`about:blank` are omitted, not translated or opened. There is no network,
profile discovery, original-profile write or reverse import. Titles and
retained URL paths, queries or fragments may contain sensitive information.
Keep the snapshot private. To load it in the experimental host, set
`OWNBROWSE_CEF_SESSION` to an absolute path to this stable regular file.

```sh
OWNBROWSE_CEF_SESSION=/path/to/new-session/session.json \
  /path/to/ownbrowse-cef.app/Contents/MacOS/ownbrowse-cef
```
