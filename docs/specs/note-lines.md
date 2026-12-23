# A line for a note from quick capture (B-127)

Many small lines during a day (a phone call, a command, a decision) belong in a note that is already running.
They are written from quick capture (`C`), or from Ctrl+K which opens quick capture, without opening the note.

## What is typed

| Typed | Goes to |
|---|---|
| `log: text` | the journal of the day, under its heading **Log**, as `- 14:05 text` |
| `>Note title: text` | the end of that note |
| `>Note title #Heading: text` | under that heading |
| `>` or half a title | the list of notes to choose from; `>` alone shows the last three used |

- Titles and headings may hold `:` or `#`: the longest one that exists is taken. Case does not matter.
- A text that begins with `[ ]` becomes a task line. Nothing else in the text is read (no dates, tags or priorities).
- `>` was free in the capture grammar; `#`, `@`, `+`, `!`, `~` and the `word:` prefixes are taken or belong to it.

## The preview says where, before Enter

Note, heading, **first** or **last**, and the line as it will be written. The heading can be picked from a list,
First or Last by a switch. A journal or a "Log" heading that is not there yet is shown as *new* and made with the line.
A note or heading named after `>` that does not exist is **offered** with a button; Enter alone makes nothing.
Two notes with one title: the one changed last, and both are shown to pick from. Half a title that holds a colon
(`>Proj: Al`) lists the matching notes instead of offering a new one.

## Writing

- **Only what was shown is written.** Enter sends the note, heading and place of the preview; when they differ by then
  (another note of that title was changed since, the heading has appeared), nothing is written, the line comes back into
  the box with the new preview, and a second Enter writes it.
- Lines are sent **one after the other**, so the next can be typed at once. A refused line stays in the box; when the box
  is closed or holds other text, a message with *Open* stays. Closing the tab asks while such a line waits.
- Each sent line carries its own **key** (B-142): sent again from where it waits, after an answer that was lost, it is not
  written twice ("had been added already", naming where it is), and when it was deleted since. The key belongs to that
  one line, not to its words: *Discard* or clearing the box ends it, and the same words typed anew are a new line. The
  browser stores nothing of it, so after a reload a line typed again is simply added; the message for a lost answer says
  "It may have been added" with *Open*. The same key with other words is refused.
- The history keeps numbers only for a line (note, revision, position, clock): no heading, no words and no print of them,
  also for notes that are not locked. A repeat reads the heading from the note as it is now, offers Undo only while the
  note is unchanged since, and with the lock closed tells nothing.
- Through the normal note save, with the revision the text was read at (tried again if the note was saved in between).
- An editor of this browser holding unsaved text for the note is waited for (this window saves at once); after eight
  seconds nothing is written. The note is read-only for the moment of the save, then shows the new text.
- What the note would refuse (a code block or comment never closed, its 2 MB limit) is said in the preview. A line that
  itself opens a comment or code block is written so that it stays words. `[x](url)` is a link, not a task.

## Undo

The note as it was when nothing changed since. Else only that line is removed, found by its place; when it is not certain
which of two equal lines is yours, nothing is removed and this is said. A note made for the line goes to the trash when
it holds nothing else. A heading made for it stays when other text was added. A failed Undo keeps *Undo again*.

## Locked notes

With the lock closed a locked note is not suggested; naming it says that it is locked and offers *Unlock…*. With the
lock open it is offered like any note (marked with a lock). Vault entries and pads are never a target.

## What is remembered

The ids of the last three notes written to, in this browser (`ppos-line-targets`): no titles or text, and no locked
note. And the keys of unfinished lines (above).

## API

`POST /api/note-lines/plan` (writes nothing), `POST /api/note-lines`, `POST /api/note-lines/undo`.
