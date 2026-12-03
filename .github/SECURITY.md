# Security policy

Ownbrowse runs third-party web content and optional third-party plugins, and it can run a terminal, so security reports are taken seriously.

## Reporting

Please **do not open a public issue** for a vulnerability. Report it privately through the repository's *Security advisories* ("Report a vulnerability") on GitHub. Say what the impact is, how to reproduce it, and the version. If you cannot use advisories, write to **gabrielpriesgorz@gmail.com** (put "Ownbrowse security" in the subject and do not include exploit details in public places).

## What counts

Anything that lets a site, a plugin, a boost or the AI agent do more than its documented limits (see "Trust boundaries" in `docs/ARCHITECTURE.md`): escaping the sandbox, reaching Node or the file system from a page, forging a sealed approval, a plugin or panel reaching the network, a boost that exfiltrates data, an unapproved terminal.

## Known limits (not vulnerabilities)

They are written down in `docs/ARCHITECTURE.md` (sections 5.2, 6.7 and 8.0): an approved theme or boost can still disguise parts of a page; with "Require my approval" off, what the agent writes takes effect unread; the seal does not stop an agent with full access to the computer.

## Supported versions

The project is a prototype: only the latest commit is supported.
