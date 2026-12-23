# ADR-0006: Password lock encrypts content, not just the screen

- Status: accepted (R-030)

## Context

The owner wants to lock some notes and boards so they open only with a
password. The app runs on an office laptop; the database file could be read by
anyone who can open the data folder (or a backup of it), so hiding content in
the interface alone would protect nothing.

## Decision

- One lock password protects every locked note and board. A random 256-bit
  **data key** encrypts the content with AES-256-GCM. The data key is stored
  only **wrapped**: by a key derived from the password (Argon2id, see the amendment
  below; originally scrypt, N=2^15, r=8, p=1) and by a key derived from a **recovery key** shown once at setup.
  The password itself is never stored.
- Each sealed value binds a label (`note:<id>`, `note:<id>@<version>`,
  `board:<id>:<item>`) as associated data, so ciphertext cannot be swapped
  between records.
- Locking a note encrypts its body **and its whole version history**, removes
  its body from full-text search, its outgoing `[[links]]` from the link index
  and its embedding from the AI index. A locked note's body is never returned
  by a list or read: the repository hides it, and its `update` cannot write the
  body column, so no code path can store plaintext over the ciphertext by
  mistake. Locked boards encrypt the text of stickies, text, shapes, frames,
  arrows and cards; search sees the title only.
- Unlocking holds the data key **in server memory only**. It is forgotten
  after a chosen idle time (1–60 min, default 10; using locked content keeps it
  open, and so does a person presenting a locked board: `POST /api/lock/use`,
  which never unlocks), on "Lock now" and when the app stops. Five wrong attempts
  in a row start a growing wait (up to 5 minutes).
- Reading, editing, deleting, exporting or removing the lock of locked content
  needs the lock to be open. Locked notes are left out of the AI, people
  mentions, vault exports and backlinks.
- Migration 0024 adds the key table and `locked` columns; its downgrade refuses
  to run while anything is locked (the content would be unreadable afterwards).

## Consequences

- Forgetting both the password and the recovery key means locked content is
  gone. This is stated at setup and in Settings.
- Titles stay visible (lists, links, ⌘K). Images placed on a locked board were
  not encrypted until the amendment about pictures below. Positions and colours on a board are not encrypted.
- Backups and `ppos export` copy locked content as ciphertext together with
  the wrapped keys: a restored copy opens with the same password. Backups made
  **before** a note was locked still hold it unencrypted; use encrypted backups
  (`ppos backup --encrypt`) or delete old ones.
- While unlocked, other programs running as the same user could call the local
  API with the token (same residual risk as T3/T4). Lock now when stepping away.

## Amendment 2026-12-23: no old text left in the database file

SQLite marks removed text as free and leaves its bytes. After locking, the text was still readable in free pages, in overflow pages, in
the search index and, while something was reading, in the `-wal` file. Measured on raw bytes; the audit log never had any of it.

| | what is left of locked text | saving a 76,000-character note / 500 board items |
|---|---|---|
| before | nearly all of it | 80 ms / 57 ms |
| `secure_delete = FAST` | words in the search index, and whole overflow pages | 83 ms / 58 ms |
| `secure_delete = ON` | words in the search index | 80 ms / 54 ms |
| **`ON`, and `optimize` of the search index when locking** | **nothing** (60 random databases) | 80 ms / 54 ms |

- Every connection uses `ON`. Locking and deleting for good merge the search index in the same transaction and then fold in the log
  (`wal_checkpoint(TRUNCATE)`, which never waits for a reader; the next unit of work tries again). Locking a note takes about 0.1 s with
  25,000 tasks and notes.
- FTS5's own `secure-delete` setting works too, but it changes the file format: SQLite before 3.42 could not read the index any more.
- **A database from before this** is cleaned once: `optimize`, then `VACUUM` (alone it copies the old words of the index). Only when
  something was ever locked. `PRAGMA user_version = 1` says it is done; it is inside the file, so a restored older backup is cleaned again.
  In the background, after a normal backup and with enough free space; saves wait for it (0.7 s at 63 MB), reading goes on. Killed in the
  middle, SQLite goes back to the file as it was.
- A new backup of a database that is not cleaned yet is cleaned in its own copy.

## Amendment 2026-12-22: stronger password hashing (B-079)

scrypt with N=2^15 is below the current OWASP guidance. New locks and new encrypted backups use
**Argon2id**; existing locks change over by themselves.

| Setting | Median time | CPU time | Memory |
|---|---|---|---|
| scrypt N=2^15, r=8, p=1 (before) | 0.06 s | 0.06 s | 32 MiB |
| scrypt N=2^17, r=8, p=1 (OWASP's scrypt setting) | 0.28 s | 0.28 s | 128 MiB |
| Argon2id 19 MiB, 2 passes, 1 lane (OWASP minimum) | 0.02 s | 0.02 s | 19 MiB |
| **Argon2id 128 MiB, 3 passes, 4 lanes: the lock** | 0.21 s | 0.33 s | 128 MiB |
| **Argon2id 256 MiB, 3 passes, 4 lanes: encrypted backups** | 0.51 s | 0.73 s | 256 MiB |
| Argon2id 512 MiB, 3 passes, 4 lanes | 1.16 s | 1.55 s | 512 MiB |

Measured on the shared 4-core build machine (Xeon, 2.3 GHz) while other jobs were running, five
runs each, memory as growth of the process.

- **Why Argon2id and not a higher scrypt cost:** it is the first recommendation of OWASP and RFC 9106,
  it is in the `cryptography` package the app already uses (44 or newer), and it uses several cores,
  so for the same waiting time a guess costs an attacker more memory and work.
- **Why two settings:** the lock is opened many times a day and has to feel instant. A backup is opened
  rarely, but its file may lie on a lost disk or in a cloud folder for years.
- **The settings are stored with the lock**, in the existing `kdf` column, now one for the password and
  one for the recovery key: only the secret that was just typed can be re-wrapped. No migration. A lock with
  a weaker setting is made stronger at the next successful unlock: the new wrapped key is computed and
  proven to open, then one row is replaced in one transaction, only if it is still the row that was
  read. A crash leaves the old row or the new one. If anything fails, the unlock still works and the next
  one tries again. A stronger setting (from a newer version) is never lowered.
- **Limits when reading:** at most 512 MiB, 10 passes and 16 lanes (old scrypt: 256 MiB, p=4), checked before
  use; one derivation at a time. Damaged settings give an error that says so.

What this does not do: a backup or an old copy of the database made before the change still holds the data key
wrapped with the old setting, and changing the password does not alter those copies either. Delete them if
they are somewhere others can reach. An **older version of the app** cannot open a lock or an encrypted backup
made by this one; go back to an older version only together with a backup made by it.

## Amendment 2026-12-23: pictures

Pictures that only locked notes and boards use are encrypted with the same data key, in files of their own with names made by HMAC. One that
something unlocked uses too stays open, and the app says so. See [the design](../specs/lock-pictures.md).

## Amendment 2026-12-23: drawings

The points of a drawn stroke (label `board:<board>:<item>:points`) and the pen's pressure (`:press`) are encrypted like the words of a board.
Both are filled up with spaces to 64, 128, 256 … points' worth first; values without that are read as well.
Boards locked before are found by looking at each unlock (an unencrypted value on a locked board; 5 ms for 2,000 strokes) and encrypted in one
transaction each. There is no mark that it was done, so a restored older backup is handled again.
