# Earlier versions of a board (B-158)

**Goal.** Go back to how a board was, days later and after the browser's Undo is gone. Nothing of the owner's drawings is ever removed by itself.

## When one is kept

Always the board as it was **before** the change, in the same transaction, so a refused save keeps nothing. The other way round, a version
that cannot be written never stops the save: it has its own savepoint, and the log says so without words of the board. Only a full disk refuses
both. A version asked for by name says that it failed; before bringing one back the editor asks for the present state to be kept
(`versions/before-restore`) and changes nothing when that fails. Never an empty board, and never
the same state twice.

| | when |
|---|---|
| pause | the first change when no item was changed for 30 minutes (looking around and renaming the board do not count as a change) |
| work | the last version is two hours old, for work without a pause |
| delete | 20 items or more go in one save, or 5 or more that are a quarter of the board |
| tidy, draw, restore | the editor says so with its save (`keep`): Tidy, mind map layout, a drawing from words, bringing back a version. On the server: grouping by theme and a mind map from a note |
| import | the board as it came in |
| named | asked for. Naming a state that was just kept by itself gives that one the name |

A large change comes in several requests. Within a minute the later ones, deletions with them, are part of the same one.

## What is stored

`board_versions`: the items as JSON without what is as in a new item, compressed with zlib; the reason, a name, how many items, and what is
different from the version before in words (worked out once, and again when the version before is removed). The title is not in it.
`board_version_pictures`: the names of its pictures, because nothing can look into the compressed part. They count as used.

- **Cost:** a normal save asks one question more (the newest version, by its key). Only a save that keeps one reads the version before.
- **Locked board:** content, name and words are encrypted with the lock's key, each under its own label (`board-version:<board>:<number>`), and
  picture names are hidden as on the board. Locking does it for the versions from before too and wipes what was readable; removing the lock
  turns it back. Time, reason and number of items stay readable, as the kinds of items on the board do.
- **Trash:** the versions wait with their board. Deleted for good, they go with it, and their pictures are marked like the board's own.
- **Export:** `content` is base64 of the zlib-compressed JSON. Backups have the tables as they are.

## Looking and bringing back

The screen lies over the board and draws a version with the board's own code, with nothing to take hold of; the board behind gets no keys and
no pointer. What is read stays in that screen, never in a cache, and goes when the lock closes. Cards show their task or note as it is now.

**Bring back** compares the version with the board and commits the difference as one step. Undo, other windows, conflicts and saving without
a connection work as for any change. An item is the same one again, with its id. A card whose task or note was deleted for good cannot come back.

**Open as a new board** is done by the server; the copy of a locked board is locked from its first moment. It takes the present title.

## Removing

Only from Settings → Backup & Data, after a question that says how many and how much: versions without a name made before a moment that is
fixed when the question is asked. Versions of locked boards only while the lock is open. The file does not shrink; the room is used again.
