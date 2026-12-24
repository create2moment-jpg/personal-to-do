# Pictures in locked notes and boards (B-143)

**Goal.** Locking a note or board also encrypts the pictures that only locked things use, its versions and the trash included. With the
lock open they show as before. Without it: 423. No picture is ever lost.

## Where a picture is

| | file | name |
|---|---|---|
| open | `note-files/ab/<sha-256>.png`, `boards/ab/<sha-256>.png` (as before) | the hash of its content |
| locked | `note-files/locked/ab/<name>.enc`, `boards/locked/ab/<name>.enc` | HMAC-SHA-256 of the old name, with a key made from the lock's data key |

- **Cipher and key** are those of the text: AES-256-GCM with the data key of the lock (ADR-0006). A new password wraps the same key again, so
  no picture changes. The file name is part of what is authenticated, so files cannot be swapped.
- **A name that is a hash of the content** lets anybody check whether you have a known picture. The new name cannot be computed without the
  key. The type is inside the file, and its length is filled up to a multiple of 64 KiB, so that the size says little.
- **On a locked board** the item held the hash in the open too. It now holds the new name, and the old one encrypted next to it
  (`style.sealed_picture`). The editor gets the old one while the lock is open. In a note the name is part of the encrypted text already.
- No table and no migration: with the key, the place of a picture follows from its name.

## Which pictures

A picture is **used openly** if any text in the database that is not encrypted has its address (every table and text column, so versions, trash,
book pages and scratch pads count), or if it is on a board that is not locked. It is **used under the lock** if a locked note (text, versions,
trash) has its address or it is on a locked board.

**Which addresses count.** Every way of writing one that would still open the file, in a locked text as in an open one:
backslash escapes, HTML entities, percent signs, capitals, `./` and `../`, a full or relative address, raw HTML (also broken
over a line). A text is read once as written and once decoded; where the folder is then not plain (`%2F`, `../`) the name counts
for notes and boards both. One recognition (`domain/pictures.py`) serves locking, "Free up space", removing an original, the words
read from pictures and the export. Testing it takes time that grows with the length of the text.

- Under the lock only: encrypted. Used openly as well: stays open, and locking says "2 pictures are also used in things that are not locked and stay readable".
- Used by nothing (an upload not saved yet, a leftover) or a file whose content does not fit its name: left as it is.
- Used openly but only there encrypted (text copied out of a locked note, a lock that was removed): put back in the open.

A picture uploaded for a locked note (the upload names the note) is written encrypted only; with the lock closed it is refused (423).

**When:** right after a save, for the pictures in it; and for everything after each unlock, each lock and each "delete for good", in the
background. An older version of the app may have changed something in between: the next unlock puts that right too.

## Files kept with a note (B-154)

The same folder (`note-files`), the same upload, the same encryption; only the ending is free, and a picture ending is kept only for that
picture. Where this page says picture, it holds for them. Their name and size are words of the note's text. They are sent only to be saved
(`application/octet-stream`, attachment). An upload in the open for a note whose text is not saved yet counts as used, so it is not
encrypted away in between. After an hour it counts no more and, with the lock open, is encrypted by itself. Nothing removes a file.
At start, half-written `<hash>.<ending>.part` files of a killed upload are removed (never one being written).

## Never lose one

- **Encrypt:** write `.enc.part`, flush to the disk, rename, read back, decrypt, compare with the original. Then, holding the database's write
  lock, look once more for open uses, and only then remove the open file.
- **Put back:** decrypt, check against the hash in its name, write and flush, read back and compare; only then remove the encrypted file.
- Killed anywhere, one complete copy is there, and both places are looked at when a picture is asked for. The next run goes on.
- While a locked note is being edited, a picture seen in open use is not looked up again for five minutes (looking through 25,000 items takes
  about 0.14 s); an unlock, a lock and a "delete for good" always look.
- One process-wide lock for moving files. The text is saved first: a failure (a full disk) never undoes or blocks a save; it is tried again.
- A run looks at all text once before it moves files. Inside the write step, where saves wait, it looks again and works out only
  what is new or changed. A text that cannot hold a name (no 64 hex digits, however written) is not decoded. When the lock closes,
  the run stops after the picture it is on.

## Existing locked notes and boards

At the first unlock, in the background: a normal backup (`...-pre-lock-pictures.tar.gz`), then the encryption, then a quiet message. Without the
backup nothing is touched. If it fails after the backup, that backup is used again for a day instead of making one at each unlock. The mark that
it is done is in the audit log, inside the database, so a restored older backup is handled again. Older backups stay.

When the app learns to recognise more, the mark has a new name, so the first run happens once more: what was locked until then and
left open is encrypted at the next unlock, after a backup. Until that unlock it stays readable, and backups made before (that one
too) keep it readable.

## The rest

- **Browser cache:** locked pictures are sent with `no-store`. Open ones were kept for a year without asking; now the browser asks each time
  (`no-cache` with an `ETag`, so nothing is sent twice). Locking something with pictures tells the browser to empty its cache.
- **Backup and restore** carry the encrypted files as they are. A picture that moves during a backup makes the backup start again.
- **An older version of the app** shows a missing picture in place of an encrypted one, and loses nothing.
- **Export:** the notes zip leaves locked notes out. Board export and the present view load pictures with the lock open, as they load the text.
- There are no thumbnails, and no text is read from pictures.

## Removing an original by hand (B-131)

After a picture is marked up, its original can be deleted for good (`POST /api/pictures/remove-original`): the open and the encrypted
file, only when nothing uses it but the history of that note or board (locked texts are read for this, so the lock must be open when
anything is locked). Otherwise nothing is removed and the answer says in words what still uses it. Older backups keep it.

- One record of uploads, one way in (`LockedPictures.add`), for pictures and for files kept with a note. An upload counts as a use for
  one hour, also of one already stored: the note, board or open editor it goes into may not be saved yet. It is kept as the file's own
  time too, so removal knows after a restart (then every recent file counts, whoever it was for). Upload, encrypting and removal take
  the same lock. The note or board being marked up does not block itself.
- A file kept with a note (a chip) is a use like a picture's. Only pictures are offered for removal.
- The note or board must exist and have had the picture. Before asking, the page saves what every window of the app in this
  browser still holds. Words read from the picture go in the same transaction.
- What still uses it is named by title; a locked note or board only as "a locked note" or "a locked board".
- On a JPEG the black-out covers 18 more pixels on each side: the format keeps the picture in blocks.

## Not covered

Older backups; what the disk keeps of deleted files; other browsers that showed the picture before; the number and rough size of the pictures.
