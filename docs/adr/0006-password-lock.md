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
  only **wrapped**: by a key derived from the password (scrypt, N=2^15, r=8,
  p=1) and by a key derived from a **recovery key** shown once at setup.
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
