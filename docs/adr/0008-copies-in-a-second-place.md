# ADR-0008: Encrypted copies in a second place, without storing the passphrase

- Status: accepted (B-084)

## Context

Daily backups lie on the same computer as the data. If it breaks, is stolen or is encrypted by malicious
software, both are gone. A copy has to be made by itself (nobody copies files by hand for years), it has to
be encrypted (it leaves the computer), and nobody is there to type a passphrase when it is made.

## Decision

**A key pair.** When the owner sets it up, the app makes an X25519 key pair.

- The **public** key stays on this computer. It is enough to encrypt.
- The **private** key is encrypted with a key made from the passphrase (Argon2id, 256 MiB, 3 passes) and is written into
  the header of every copy. So **one copy and the passphrase are enough** on a new computer; there is no key file
  to lose.
- A random **origin secret** is kept on this computer and, with the private key, inside the encrypted header part.
  It goes into the key of every copy. Without it, anybody with the public key could make a file that opens
  with the owner's passphrase, and a restore would bring in foreign data.
- Every copy has its own content key (new key pair per file, HKDF-SHA256, AES-256-GCM in 1 MiB chunks, as for other encrypted
  backups). The format is described in `infrastructure/backup_crypto.py`.

| Instead of | Why not |
|---|---|
| Storing the passphrase or a key made from it on this computer | Whoever reads the data folder, or an old backup of it, could open every copy, also past ones |
| The system keychain | Not there on every Linux desktop or server; a restored computer does not have it |
| Asking for the passphrase at every start | Then it is not automatic, and copies stop quietly |
| The `age` format | A public-key recipient would need a separate key file for the restore, or `age` in `age`; and it does not say who made a file. The vault uses it for other reasons |

**The folder.**

- The app never waits for it: one background thread touches it; pages show what the last run found. A share that hangs or a
  missing disk does not slow anything else down, and a restore does not wait for it either.
- At set-up a small note is left in the folder. Without the note nothing is written: an empty mount point looks like a
  folder, but is on the wrong disk.
- A copy is written as `.partial`, forced to the disk, **read back, decrypted and compared**, and only then gets its
  name. The archive itself is checked before that. Existing names are never replaced.
- Copies are kept for ever unless the owner sets a limit. Only then, and only after a newer copy was checked, are the
  oldest deleted: right name **and** this set-up's id inside the file. A renamed copy, another computer's copies and all
  other files are never touched.
- A damaged, missing or empty database is not copied (`PRAGMA integrity_check` on the snapshot), so nothing older is deleted for
  it. The daily backup on this computer follows the same rule; the safety backup before a restore does not, because the
  restore is the repair. A database that is gone while backups exist is not replaced by an empty one at the next start: that one
  would pass every check. The check takes about a second for 200 MB, 3 % of making the backup.
- Copies dated in the future (the clock was wrong) do not count for the limit until their date has come.
- Tried once a day while a page of the app is open, again after 5 minutes (folder missing) or 15 (other problems). A note at the top
  of the app appears when the last good copy is older than the chosen number of days (7).

**The set-up belongs to this computer.** It is in the data folder's `config/`, is left out of backups like the API
token, and a restore keeps the live one. A new computer does not start writing into the old one's folder.

A data folder that is **copied by hand** takes the set-up along, with its id. So the name of every copy also holds a mark of the computer:
a hash of an id in the user's folder for program state (outside the data folder, in no backup), of `/etc/machine-id` on Linux (for when
the whole home folder is copied), and of the set-up's id. Only copies with this computer's mark are counted and deleted. A new id (a new
container, a system installed again) means that older copies stay, which is the safe side. Copies from before this mark
stay too in a synced folder; in any other folder the id inside is enough for them, as before. A folder that no longer looks synced loses
nothing in the first run that sees it so.

**In a synced folder** (B-139) at least three copies stay, and nothing is deleted in the run that wrote: an old copy goes at the start of
a later run, after the newest one was read again and has the check sum it was written with.

## Limits

- **A lost passphrase means the copies made with it are lost,** for ever. The app can check a passphrase ("Do I still know it?") but
  not recover it; a new one is only for the copies made from then on.
- Someone who can read this computer's data folder can read the data itself, and could make copies that look genuine. The key
  pair protects the copies, not the computer.
- Someone who can write to the folder can delete copies, or put an older one in the place of a newer one. The app shows when it made
  the last one; compare the date in the file's name when restoring.
- Changing the passphrase does not change copies already made. If the old one became known, delete those copies.
- A disk that is always connected can be encrypted by malicious software together with the computer. Unplug it between copies,
  or use a synced folder that keeps old versions.
- "Read back" asks the system to read from the disk instead of memory. A network share or a USB case may still answer from its own memory.
- For a synced folder the app knows that the file is in the folder, not that it was uploaded. Files that are only online are not opened:
  not counted, not deleted (B-139).
- File names show when copies were made, and their sizes how much data there is.
- The restore in the browser takes files up to 2 GB; `ppos restore <file>` has no limit.
