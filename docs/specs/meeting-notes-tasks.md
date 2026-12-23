# Meetings, notes and tasks as one (B-119, B-120, B-121)

Goal: what is agreed in a meeting is not lost. Three steps, each useful alone, each pushed alone.

## Rules for all steps

- The app never changes the text of a note in the background. A note changes only by typing in it, or by a tick the owner makes.
- A task made from a line is made on a click. Nothing is copied, moved or ticked by itself.
- Locked notes: no task from them, no open points from them, nothing about their text in an index, not even their count.
- The text stays plain Markdown that is readable in any other program.
- AI is not used in these steps. Trashed and archived notes do not count.

## Step 1: a task tied to its line (B-120)

- "Make a task" (selection, `/` menu, block menu) on a list or checklist line makes the task and adds a link to the end of that line:
  `- [ ] Send figures to Ana [task](#/task/<id>)`. A plain list line or paragraph becomes a checklist line only if the owner
  chose "Make a task and keep it here"; otherwise it behaves as today (note unchanged). The Undo in the message takes back both;
  Ctrl+Z takes back only the link in the line (the task stays).
- **The task is the truth.** The editor shows the link as a small chip (status, planned day) and shows the box by the task's
  status, not by the letter in the text. A click on the box sets the task done or open again; a click on the chip opens it.
- `[x]` in the text is brought in line only together with the note's own next save, and in exports. No save is made for it alone.
- Task deleted: the chip says "deleted"; the box becomes an ordinary one again with its last state. Restored: tied again.
  Known: a task removed for good (purged) leaves no state behind, and nothing is written to notes for it: the box then
  shows the letter in the text, which may be older than the last tick of the task.
- The task shows "From note: <title>, <line>" with a link to that place. Ticked in Today, Week or Board: an open note follows live.
- Copying the line into another note keeps the tie (two places show the same task). Moving, splitting and joining notes too.
- A task that repeats: the chip shows the present one; ticking it does what ticking does everywhere.

## Step 2: open points (B-121)

- One list of all unticked checklist lines: Notes → **Open points**, also in Ctrl+K. Grouped by note (default), person, project;
  filter by text. Lines with a tied task that is done do not count. Newest notes first, older than 90 days folded, never dropped.
- A table `note_points` (note, position, heading, text, done, task, digest), written in the same transaction as the note, as the
  link index is; rebuilt once by the migration. Never for locked notes; locking removes the rows, unlocking for good adds them.
- A tick here changes the note through the normal save (version, conflict check). It finds the line by position and text; when
  the note was changed in between or is open with unsaved text, nothing is written and the list is read again.
- Person: people linked to the note or its meeting, `[[Name]]` in the line. "Make a task" on a point works as in step 1.
- People → a person shows their open points.

## Step 3: the meeting page (B-119)

- A meeting has **Open note**. The first time it makes one note (title "<meeting>, <date>", home Meetings when there is one,
  linked to the meeting, its people and topic); after that it opens the same one. Two clicks or two windows never make two.
  A deleted note: ask "restore" or "make a new one".
- The text of the small box on the meeting today is offered as the first paragraph, and stays in the meeting.
- Template: the one chosen for this series, else a short one (Notes, Decisions, Open points). Chosen in the series' settings.
- **Open from last time**: above the text, not in it, the open points of the notes of earlier meetings of the same series
  (for a 1:1 also those with the same person). They are the original lines: ticking one ticks it where it stands. Can be folded.
- Today and Week: a meeting with a note shows a small note sign. "Prepare 1:1" adds to this note when it exists, by the rules
  of `domain/note_refresh.py`.

## Tests that must exist

- Ticking a task elsewhere while its note is being typed in: no conflict, no lost letter.
- The tie survives: edit around it, undo, versions and restore, move to another note, export and import, rename.
- Locked: nothing of a locked note in `note_points`, search or the open points, also after locking later and after restart.
- Tick in open points against a changed note writes nothing. Two windows on "Open note" make one note.
- Migration up, down and up with data. 5,000 notes with 20,000 points: list under 200 ms of work, counted in rows and steps.
