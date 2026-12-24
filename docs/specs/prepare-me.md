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

A team meeting (three or more people, or a project) shows it by project first and by person second. "Put into the note" writes the
chosen lines into the meeting's own note by the rules "Prepare 1:1" has today (made if there is none, added to, never
overwritten, Undo). Prepared twice, only what is new is added: a chosen line is compared with what the note holds now, so
one that was taken out of the note and is chosen again goes in again. The title of a locked note or board is not chosen
by itself.

### The owner's own lines

A line leaves its box only when the server has said that this very line is in the note now.

| Where a line is | When | Shown |
|---|---|---|
| The box of the sheet (kept with the meeting, or with the person while there is no meeting) | typed or spoken, and not yet in a note | in the box |
| Kept with the person | typed before a meeting with them existed | "Noted earlier" on their next one-to-one |
| Kept with a meeting that is over (ended, skipped or removed) | never put into its note | "Noted earlier" on the next meeting of its series or with its people, "from 17 Dec" |
| Kept with a meeting whose note is locked | typed before the note was locked (it is not locked itself) | no box; the lines, "Not locked", with Copy and Remove |
| In the note | after "Put into the note" | in the note |

The only ways a line leaves where it is kept: it is in the note and the server has confirmed it; or the owner deletes it
(in the box, with Remove, or by deleting the person, which Undo brings back). Undo of "Put into the note" adds the lines
back to the box. A line is put in as text: it opens no code block, comment or heading. The "Conflict copy" line a field
writes above a second text is never put into a note.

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

- Every line has a source that opens; nothing of a locked item in the sheet, the note, copied text or a request to the model;
  the lock closing while the sheet is open.
- Prepared twice, on two windows, with the note open and being typed in: no line of the owner lost, none doubled; Undo.
- Random sequences of typing, putting, Undo, reload, a second window, a failed write and the lock: no typed line is ever
  in neither place. A restore with own lines in the box.
- The sheet answers in under 100 ms with 5,000 notes, 10,000 tasks and three years of meetings.
- Two people with the same first name; a person renamed, merged, deleted; a meeting without people; a first meeting ever.
