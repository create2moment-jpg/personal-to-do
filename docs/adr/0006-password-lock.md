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
  open), on "Lock now" and when the app stops. Five wrong attempts in a row
  start a growing wait (up to 5 minutes).
- Reading, editing, deleting, exporting or removing the lock of locked content
  needs the lock to be open. Locked notes are left out of the AI, people
  mentions, vault exports and backlinks.
- Migration 0024 adds the key table and `locked` columns; its downgrade refuses
  to run while anything is locked (the content would be unreadable afterwards).

## Consequences

- Forgetting both the password and the recovery key means locked content is
  gone. This is stated at setup and in Settings.
- Titles stay visible (lists, links, ⌘K). Images placed on a locked board are
  not encrypted. Positions and colours on a board are not encrypted.
- Backups and `ppos export` copy locked content as ciphertext together with
  the wrapped keys: a restored copy opens with the same password. Backups made
  **before** a note was locked still hold it unencrypted; use encrypted backups
  (`ppos backup --encrypt`) or delete old ones.
- While unlocked, other programs running as the same user could call the local
  API with the token (same residual risk as T3/T4). Lock now when stepping away.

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
