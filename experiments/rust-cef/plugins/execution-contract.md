# CEF plugin execution

The host accepts one directory from the shell's native CEF folder dialog. It
pins the directory hierarchy while reading, rejects links, bounds file counts
and sizes, and validates declared assets and permissions from the captured
manifest. The review and the installed package use the same in-memory bytes.
The shell may identify a pending review by its digest and installed actions by
their IDs. It cannot choose source paths or supply code or approval metadata.

Each invocation receives a new ephemeral request context, client and random
origin under the registered `ownbrowse` scheme. Its factory serves the exact
approved entry document and, for commands, three local scripts. The browser
intercepts requests, checks the method and URL, cancels external loads, denies
popups, file dialogs, downloads and permissions. The CEF resource handler sets
its response headers directly on the response. Chromium applies a restrictive
CSP and a Connection-Allowlist to the document. Panels have an opaque sandboxed
origin and allow inline scripts and styles. Commands allow scripts from their
own origin. Neither context permits WebRTC connections.

The command main frame gets a message router. The browser checks sender,
browser identity, main-frame identity, URL, invocation lifetime and approved
permissions before dispatch. The API supports messages and reading, opening
or navigating the active normal tab. A command expires after ten seconds.
A single panel can occupy the shell's content rectangle. Closing it restores
the normal tab. Plugin views do not enter session history or tab restoration.

The built-in settings UI renders review and message text with DOM text nodes.
An approved theme receives the declared high-impact interface styling
permission. Its constructed stylesheet is installed before user customization
and removed on revocation. The backing records and seal key live outside the
selected source folder.
