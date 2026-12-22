# ADR-0007: One workspace per person; GitHub holds code only

- Status: proposed (R-052). The preparation (B-089) is approved work; everything after it waits for the owner.
- Extends ADR-0002 (private data boundary).

## What goes where

| Kind | Examples | Lives in | In GitHub? |
|---|---|---|---|
| Code | app, migrations, tests, made-up demo data, docs | this repository | yes |
| Personal data | tasks, notes, boards, documents, settings, layouts, AI history | the person's workspace folder | never |
| Machine settings | port, data folder, local AI address | `.env` or `~/.config/ppos` | never |
| Access keys | API token, paired browsers | workspace `config/`, left out of backups | never |
| Vault | passwords and keys | its own encrypted file | only encrypted, in the person's own private repository |
| Backups | whole workspace, encrypted | USB disk or another folder | no: large, and Git keeps every version |

Checked 2026-12-22: the repository is private; its history has no database, document or key files and no
known key patterns. The guard (`scripts/check_repo_safety.py`) runs before each commit and in CI.

One soft spot: the backlog and plans quote the owner's requests word for word, including how they work.
That is fine in a private repository, but should be separated before anyone else gets access (B-091).

## Options for more than one user

| Option | For | Against |
|---|---|---|
| A. Each person installs the app | Works today, complete privacy | Nothing can be shared |
| **B. One installation, one workspace folder per person** | Complete separation: own database, files, lock and backup. No change to the tables | Sharing needs an extra step (C) |
| C. B plus shared workspaces with members | Teams can share a project or a board | Needs a server, sign-in, HTTPS, permissions and live updates |
| D. One database with a user id on every table | Usual for cloud products | About 50 tables and every query change; one missed filter shows one person's notes to another |

## Decision (proposed)

Go A, then B, then C only if a real need appears. Never D for personal data.

This fits the code: no table knows about users, and one `Container` is built from one data folder. Several
users means several containers, chosen per request. A mistake there fails to find a folder; it does not
mix two people's rows. Moving, backing up or removing one person is one folder.

## Steps

1. **Now, with the architecture work (B-089):** every request asks for "the current workspace" in one place,
   and nothing keeps a workspace in a global. One workspace stays the default, so nothing changes to look at.
   A test runs two workspaces in one process and proves that nothing crosses over: database, files, search,
   caches, background jobs, browser storage and paired browsers.
   Done 2026-12-22, except browser storage: it has no workspace in its keys yet and needs one before step 2.
2. **Later (B-090):** profiles on one computer, for example "Private" and "Work", each with its own lock and backup.
3. **Only if needed (B-092):** a server for several people: sign-in (company single sign-on where possible),
   HTTPS, roles, shared workspaces, administration without access to private content.

## Consequences

- People on one server must trust its administrator, unless content is locked with their own password.
- An upgrade migrates every workspace; each is backed up first, and one failure must not stop the others.
- Company use brings its own questions (privacy law, works council, licence of the code) that code cannot answer.
