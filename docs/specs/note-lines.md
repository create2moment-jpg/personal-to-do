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
Two notes with one title: the one changed last, and both are shown to pick from.

## Writing

- Through the normal note save, with the revision the text was read at (tried again if the note was saved in between).
- An editor of this browser holding unsaved text for the note: in this window it is saved first; if text is still unsaved
  (another window, a save that failed) nothing is written and the line stays in the box. The note is read-only for the
  moment of the save, then shows the new text.
- **Undo** (in the toast): the note as it was when nothing else changed since; else only that line is removed, and if it
  was changed meanwhile nothing is removed and this is said. A note or heading made for the line stays when other text
  was added since.

## Locked notes

With the lock closed a locked note is not suggested; naming it says that it is locked and offers *Unlock…*. With the
lock open it is offered like any note (marked with a lock). Vault entries and pads are never a target.

## What is remembered

The ids of the last three notes written to, in this browser (`ppos-line-targets`). No titles or text, and no locked note.

## API

`POST /api/note-lines/plan` (writes nothing), `POST /api/note-lines`, `POST /api/note-lines/undo`.
