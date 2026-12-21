# Plan: scratchpad, vault, organised notes, faster backend

Status: proposed 2026-12-21, waiting for the owner. Backlog: R-043 to R-046.

## Rules for everything below

1. Nothing typed is lost: saved locally at once, then in the database.
2. Open formats: every kind of data can be read without this app.
3. One idea for one job: extend what exists before adding a new concept.
4. Small, reversible migrations; each wave ships and is useful on its own.
5. AI proposes, the owner approves. The vault is never visible to AI.

## 1. Scratchpad (R-043)

A plain-text pad for drafts and copied commands, open from any page with one key.

- Monospace, no formatting, nothing auto-corrected: a pasted command stays exactly as pasted.
- Tabs. Saved while typing: first in the browser, then in the database. Survives closing, a crash
  and a shutdown.
- Clean-up tools: trim, join lines, one line per item, sort, remove duplicates, straight quotes,
  strip `$` prompts, format JSON. Undo for each.
- One click to copy all, or turn the pad into a note, task or prompt.
- Pads not touched for 30 days move to an archive; they are never deleted automatically.
- A pad that looks like it holds a key or password suggests the vault.
- The app has to be running after a restart, so it can start at login (opt-in, B-072).

## 2. Vault for passwords and keys (R-044)

- **Its own file, not a table in the app database.** It stays out of search, AI, exports, logs and
  history by construction.
- **Standard format: [age](https://age-encryption.org) with a passphrase** (library: `pyrage`; check
  its licence and wheels first). The file opens with the public `age` tool even if this app is gone.
  Names and web addresses are encrypted too, not only the passwords.
- Its own master passphrase, separate from the note lock. The app proposes six random words.
- Entries: name, user, password, web address, notes, custom fields; types for login, API key, SSH key
  and server. Generator, copy with the clipboard cleared after 30 seconds, hidden by default, locks when idle.
- **Sync: a separate private Git repository** that holds only the encrypted file. Never this code
  repository. The app refuses to push anything that is not age-encrypted, and pulls before it pushes.
- Recovery: a printed recovery sheet, and a check that the pushed copy really opens.

What the owner should know before relying on it:

- Git keeps every old version forever. If the repository ever leaks, old versions can be attacked
  offline, and changing the passphrase does not protect them. The passphrase must be strong from day one.
- While it is unlocked, malicious software on the laptop could read it. That is true of every
  password manager, but established ones have been audited and fill in passwords only on the right website.
- Recommendation: use the vault for API keys, tokens, servers and licences; keep bank and main e-mail
  logins in an established password manager.
- Employer credentials: check company policy before putting them in a personal repository.

## 3. Organising notes (R-046)

Today a note has a kind, tags and links, but no home. The table has a `project_id`, yet the Notes
screen does not offer it. That gets hard to use after a few hundred notes.

**Every note has one home; links and tags connect it to everything else.**

| Part | What it is |
|---|---|
| Inbox | Where new notes land. Nothing has to be decided while writing |
| Projects | The projects tasks already use. Finishing a project archives its notes with it |
| Areas | Ongoing topics such as Career, Team, Health. Sub-folders up to three levels |
| Library | Reference to keep: articles, how-tos, commands |
| Archive | Out of the way, still found by search. Nothing is deleted |

- Meeting notes, journal and templates file themselves by their kind.
- Saved views: Inbox, This week, By person, Not opened in 6 months, plus your own.
- **Weekly tidy (5 minutes, part of the Friday review):** the local model suggests a home and tags for
  each Inbox note; the owner accepts or changes them. Works by hand without AI.
- Obsidian export writes homes as folders, so the structure is portable.

## 4. Storage and backend (R-045)

**Verdict: keep SQLite and the current layered design.** For one person on one laptop this is the
modern choice: no server, one file, instant, easy to back up. PostgreSQL or a cloud database would add
work and give nothing back here. What needs work is how we use it.

Measured with 20,000 tasks and 5,000 notes (roughly five years or more of heavy use), on a test machine:

| Call | Time | Verdict |
|---|---|---|
| Today, Week, task list, search | 19-58 ms | good |
| Create a task | 14 ms | good |
| Roadmap totals, outline, breadcrumbs | 102-166 ms each | reads every task each time |
| Links panel of a note | 862 ms | loads every note one by one |
| Six roadmap calls at once | 1.4 s | they wait for each other |
| Any read while a 1.5 s write runs | 1.5 s | blocked |

Improvements, in order:

1. **B-080** Reads stop taking the write lock (every request does today). Small change, helps every screen.
2. **B-081** Fix the slow calls: find mentions through the search index, load only trees that have levels.
3. **B-082** A speed test with this data size in CI, so the app stays fast as it grows.
4. **B-083** Generate the web app's types from the API instead of copying them by hand.
5. **B-079** Stronger password hashing for locks and encrypted backups. Today's scrypt cost (2^15, 8, 1) is
   below current OWASP guidance; existing locks upgrade at the next unlock.
6. **B-084** Automatic encrypted backup to a second place (USB or a synced folder). Not Git: every backup
   is a new large file that Git keeps forever.

**Encryption at rest:** the database itself is not encrypted, only locked items are. Turn on disk
encryption (FileVault or BitLocker). Encrypting the whole database (SQLCipher) needs a native add-on on
every platform; revisit if the data ever has to live on a shared machine.

## Order

| Wave | Contents | Why now |
|---|---|---|
| 1. Never lose anything | B-071, B-072, B-080, B-051, B-052 | Daily pain, small, low risk |
| 2. Notes stay organised | B-073, B-074, B-066, B-075, B-081 | Cheaper before there are hundreds of notes |
| 3. Vault | B-076, B-077, B-079, B-084 | Security work: built alone, reviewed separately |
| 4. Canvas and editor | B-070, B-053 to B-058, B-065, B-067 | Comfort |
| 5. Ideas become work | B-059, B-061, B-060, B-082, B-083 | Builds on organised notes |

## Decisions for the owner

1. Vault: age file in a separate private Git repository, for keys and servers but not bank or main e-mail?
2. Notes: Inbox, Projects, Areas, Library, Archive as the homes?
3. Scratchpad: untouched pads archived after 30 days?
