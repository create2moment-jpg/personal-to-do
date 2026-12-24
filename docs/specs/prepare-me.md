# Prepare me: what matters before a one-to-one, a team meeting or a dialogue (B-180)

For somebody who guides two people, works in several streams and has reviews and development dialogues. Ten minutes before a
conversation the app answers: **what did we agree, what is open, what did I hand over, what do I want to say**, each line with
its source. Not a new place to keep things: it gathers, the owner chooses, and the result is an ordinary note.

## Rules

- **Read from data first.** Everything on the sheet works with the AI off. The local model may only add proposals, marked as
  such, each with the lines it rests on; a proposal without a source is not shown.
- **Nothing is made up and nothing is judged.** No scores, no ranking of people, no guesses about how somebody feels or
  performs. What the app does not know is not on the sheet.
- Every line opens its source. A line can be left out with one click; what is left out stays out of this note only.
- Locked notes and boards: title as in the lists, never their text, not to the model, not in copied text. The vault never.
- What is there already is used and extended, not doubled: "Prepare 1:1" (`application/people.py`, `prepare`, its note rules and
  its Undo), "Prepare a meeting" of the assistant (`application/ask.py`), reviews (`application/reviews.py`), a project's weeks
  (`application/project_page.py`), evidence, skills and goals.

## Step 1: handed over

The gap in daily work: today a task names a person only by its words.

- A task can be **with somebody** (`tasks.with_person_id`, a person of the People page; migration). It stays the owner's task:
  it means "this is with Sam now, and I want to know how it goes". Deleting the person clears it, merging people carries it.
- Set in the task's details and on its card's menu ("With…"), and in quick capture. The person shows as a small name on the card.
- On the person's page, **With Sam**: open tasks handed to them, since when, the last change, late ones first; then the done ones of the
  last weeks. In the task lists a filter "With somebody".
- Export, import, undo, search and the project page know it.

## Step 2: one sheet for one-to-ones and team meetings

A button **Prepare** on a meeting (list, day, project page), on a person, and in `Ctrl+K`. It opens one sheet:

- **Last time:** the last meeting of this series, or with these people: its open points and what was agreed.
- **Open between us:** tasks with them, tasks and open points that name them, what the owner owes them.
- **Since then:** done tasks with them or in the meeting's project, notes and boards changed there.
- **To say:** the person's talking points, the project's next step; lines of the owner's own, typed or spoken.

A team meeting (two or more listed people, or a project and nobody listed) shows it by project first and by person second. "Put into the note" writes the
chosen lines into the meeting's own note by the rules "Prepare 1:1" has today (made if there is none, added to, never
overwritten, Undo). Prepared twice, only what is new is added. A line read from the data that an earlier version of the note had and that is
gone from it now (deleted, reworded, tidied away) starts left out, marked "was in the note", with + to add it: it never
comes back by itself. What "Undo" took back was not removed by the owner: after it the sheet is as before. The title of a locked note or board is not chosen by itself either.

### What may stand on which sheet

A team sheet may be on a shared screen, and what is written from it may be read by others.

- "Everybody there" below means that everybody on the sheet was at that meeting. A sheet with nobody listed takes a last
  time, and changed notes, only from a meeting with nobody listed in the same series or the same project under the same
  title: an emptied one-to-one (its person deleted) is not that.
- A one-to-one is a meeting with one listed person. "Prepare" on a person is always a one-to-one (their next, or none).

| Line on a team sheet | Why it is fit for a shared screen |
|---|---|
| Title and day of the last time | only a meeting everybody there was at; never a one-to-one |
| What was agreed and the open points of its note | the note of that same meeting, which they were all at |
| Title of a locked note or board | the title, as in the lists; not chosen by itself |
| Tasks with somebody who is there | work handed over: the title and since when. No due date and no "late": that is for the one-to-one |
| Done tasks, with them or in the meeting's project | finished work |
| Open points that name somebody | only from notes of meetings everybody there was at |
| Next step, blocked tasks, changed notes and boards | of the meeting's own project only; no notes of meetings somebody was not at, no one-to-one preparations |
| Another project's name | only as the heading over tasks that are with somebody there |
| Noted earlier | only what was noted for these same people (below) |

Never on a team sheet: talking points, the small box of a meeting (the owner's own jotting), tasks that only name a
person, points from the owner's other notes, anything noted for one person. A one-to-one sheet leaves out points and notes
from meetings the person was not at.

What was noted on a meeting that is over shows on a later one:

| Noted on | Shows on a later sheet |
|---|---|
| a one-to-one | only with that same person alone (or on their own sheet) |
| a group | only with exactly the same people, or in the same series with nobody new (at least two); never on a one-to-one |
| a meeting with nobody listed | with nobody listed, in the same series or the same project under the same title |
| a series somebody has joined since (or that is another person's now) | not shown: "2 lines from 17 Dec are kept with that meeting", with a way to it, none of their words |

The people who count are those the meeting had when the line was typed (kept with the lines), not those on record now:
deleting a person does not turn a group's lines into a one-to-one's.

### The owner's own lines

A line leaves its box only when the server has said that this very line is in the note now. Own lines always go in,
whatever the note held before. One typed line is one line in the note, and stays the text typed.

| Where a line is | When | Shown |
|---|---|---|
| Kept with the meeting (or with the person while there is no meeting) | typed or spoken, and not yet in a note | in the box |
| Kept with the meeting, apart | somebody is on the meeting who was not when they were typed, or one person is left of a group | the box starts empty; "Noted when this was only with Ana", the words on request, not chosen, with Copy, "Use here" and Delete |
| Kept with the person | typed before a meeting with them existed | "Noted earlier" on their one-to-one |
| Kept with a meeting that is over (ended, skipped or removed) | never put into its note | "Noted earlier" where the table above says, "from 17 Dec" |
| Kept with a meeting whose note is locked | typed before the note was locked (it is not locked itself) | no box; the lines, "Not locked", with Copy and Remove |
| On the page only | typed for a meeting whose note was locked meanwhile | "This note is locked now. Not saved." The server refuses it, and the browser keeps no copy |
| Kept with the person | from the person's page, while the meeting's note is locked | in the box; the sheet says it goes into a separate, open note |
| In the note | after "Put into the note" | in the note |

Somebody added while a line is being typed: the box changes only when it is left, and the line is kept for the people it
was begun for. A meeting whose locked note is in the trash is still locked. A copy in the browser that the server refuses
because of the lock is dropped.

Two windows on one box are merged line by line against the text both knew: added lines of both stay, a line removed in
one and untouched in the other goes, one reworded in both keeps both; no marker, none twice, the cursor stays. The box
takes what is typed; past 20,000 characters it is not saved, past 50 lines (or a line of 500 characters) it cannot go
into the note, and the sheet says which.

The only ways a line leaves where it is kept: it is in the note and the server has confirmed it; or the owner deletes it
(in the box, with Remove, on lines that stand apart with Delete, or by deleting the person, which Undo brings back). Undo of "Put into the note" adds the lines
back to the box. A line is put in as text: it opens no code block, comment or heading. The "Conflict copy" line a field
writes above a second text is never put into a note.

"Export everything" has the own lines as a table, with the meeting or person and its day; never those of a meeting whose
note is locked, also when locked things are asked for.

### Limits

- Lines typed on a one-off meeting that was never put into its note show on a later sheet only for the same people (a
  meeting with nobody listed: the same project under the same title); otherwise they stay on that meeting, without notice.

## Step 3: a review or development dialogue

- An occasion with a date ("Development dialogue, 12 March") and a period. A review of the app can be its start.
- The sheet gathers over the period, by project and by goal: outcomes (evidence, done work, finished stories), the weeks of each
  project, skills with their earlier and present rating, feedback notes, what was handed over and to whom, open goals.
- The owner marks the few lines to bring (three to five are suggested as a number, nothing is chosen for them) and writes per
  line: what it changed, what I learned, what I want next.
- Then: a one-page note for the conversation, copy as text, print. During the conversation: agreements as open points of
  that note; the next occasion begins with them.
- It says what it cannot know: work done outside the app, and since when something is recorded.

## Step 4: the local model, if there is one

"Suggest questions and points" on the sheet: a few open questions, points easily forgotten, a shorter wording of a chosen line. The model
gets only the lines on the sheet. Each proposal names its lines and is added one by one.

## Not in these steps

Notes about people that the owner did not write, performance scores, sharing the sheet with others, reminders by e-mail.

## Tests that must exist

- What was noted or said to one person never reaches a sheet with others: one-to-one, team, somebody joined, somebody
  left, a renamed series, meetings without people, a person deleted; lines typed before somebody was added.
- Every line has a source that opens; nothing of a locked item in the sheet, the note, copied text or a request to the model;
  the lock closing while the sheet is open.
- Prepared twice, on two windows, with the note open and being typed in: no line of the owner lost, none doubled; Undo.
- Random sequences of typing, putting, Undo, reload, a second window, a failed write and the lock: no typed line is ever
  in neither place. A restore with own lines in the box. The same walk through the real page runs as a night test
  (`PPOS_NIGHT=1`, `e2e/night-prepare.spec.ts`).
- The sheet answers in under 100 ms with 5,000 notes, 10,000 tasks and three years of meetings.
- Two people with the same first name; a person renamed, merged, deleted; a meeting without people; a first meeting ever.
