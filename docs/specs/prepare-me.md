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

As built:

- **Dialogues** is the second tab of Reviews. An occasion has a title, a kind, a date, a period, and optionally a person
  and a review. It is reached there, from the preparation sheet ("This is a review or dialogue"), from `Ctrl+K`, and
  Today shows its title and date during the two weeks before it, nothing else.
- **For one person.** What was typed, what was agreed and what is carried over show only on an occasion of the same kind
  with exactly the same person. With nobody named, a review or development dialogue follows the last one with nobody
  named (most people have one lead); the kind "other" follows none. Deleting the person does not hand their occasions to
  anyone. The page of an occasion is on no preparation sheet, and its opening line names the person without linking them.
- **Two parts.** Where the two columns do not fit, a switch shows "The period" or "What I bring" (with its count), each
  keeping its place. The page's buttons stay at the bottom of the screen.
- **Handed over** gives the title and since when, no counts and no state. It lists what was handed over, changed or
  finished in the period; a task handed over before it and not touched since is not in it. ("Changed" is the last
  change: an edit made after the period hides an earlier one.)
- **The page** holds, in this order: what was agreed last time, what I bring, what I want to ask, what I want to agree
  on, and "Agreed" for the conversation. It is added to, never written over. A line that was written into it and is gone
  now (removed or reworded there) is not written again; it is listed as "was in the note", not chosen. What is typed
  afterwards goes in without the removed words. An Undo of an addition is no removal.
- **Rewording in the app.** A list line the app wrote, still in the part of the page it was written into ("What I
  bring", "What I want to ask", "What I want to agree on") and untouched, is replaced by its new wording, in place.
  Nothing is ever rewritten under "Agreed", "Agreed last time" or a heading of the owner's: a line moved out of its
  part is the owner's from then on, and so is a paragraph typed with the same words. A changed line stays, the new
  wording goes beside it, and the screen says how many older wordings are still on the page (an estimate: a line
  rewritten completely is counted as older only if it stands where the app's line stood). A checklist line is never
  reworded. Undo brings back exactly what was there. Pressing "Make the page" again with nothing new changes nothing.
  The record of what was written keeps where a line came from and a fingerprint, no words; the fingerprints are keyed
  with a random key of the occasion, stored (and encrypted) with it.
- **Typed text.** Several lines typed in a field are several lines on the page. Two lines of your own with the same words
  keep their own texts. A field that holds two versions after a change in two places says "Two versions, please tidy"
  and is left out of the page until it is one again; "Make the page" names what was left out. The marker line itself is
  never written.
  What to ask, what to agree on and a line of your own are boxes of lines: changes from two windows are merged line by
  line, with no second version. The other fields keep both versions.
- **What may be made from a page.** The page is about one person, so nothing is made of it that a model reads or
  others are shown, except by the owner's own hand:

  | From a page | Decision | Why |
  |---|---|---|
  | "Turn into" in the small window (task, prompt), also with words selected | not offered | a prompt is for the model, and a task is read by it |
  | A task from a line, a selection or a checklist line | only a line under "Agreed", with its words alone (no title of the page, no link) | an agreement is the owner's to act on |
  | A task from an open point in the list | only an open point under "Agreed", with its words alone | the same |
  | The page dragged onto the Prompt Book | refused, like a locked note | a prompt page is for the model, and it is in search |
  | A template insert, when the page is made a template | allowed; a new note made from it is a page too | putting it into a note that is there is the owner's own choice |
  | A card of the page on a board | the title only, also in the board's versions, when presented and for the model | a board is shown to others |
  | A mind map on a board | refused, and not offered on the note | what is on a board is read by the model and can be presented |
  | Writing help, prompts on the note, "ask", minutes' summary, brainstorm cards, tidy | refused (below) | a model would read it |
  | Scratchpad, workflow, evidence, decision, meeting | nothing needed: the app makes none of these from a note | |
  | A drawing, a picture, a small window itself | allowed | they add to the page or show it to the owner |
  | A new note from it | allowed; that note is a page too (below) | |
  | Copying text by hand | allowed | the owner's to place |

  A task made this way is an ordinary task: it is in search, lists and what the model may read, as any task is.
- **A note made from a page is a page too**, so it stays out of the collections and away from the model like its source:
  a part moved or copied into a new note; "Save as new note", "Keep mine as a copy" and a recovered or unsaved copy;
  minutes saved as a new note; a note made from the page used as a template; a note brought in from an exported file
  that names a page (beside it, or after it was deleted for good). A note restored from the trash or to an earlier
  version is the same note. The app has no duplicate or split of a note. Text copied by hand, also with "Move to note"
  into a note that was there, is the owner's to place. An export brought into another installation is not recognised.
- **The period** of a new occasion follows the last one of its kind. When that one lies in the future, the kind's usual
  length is taken instead.
- What was agreed stays readable on the next page if the earlier page is locked later: it was written there as ordinary
  lines of an ordinary note. The "Agreed last time" block on the screen stops showing it.
- **The lock.** Everything typed for an occasion is one stored document. When the page of the occasion is locked, that
  document is encrypted with the lock key in the same step, and decrypted when the lock is removed from the page. With the
  lock closed the screen shows the title and facts only; with it open, the text is shown and cannot be changed. A save
  that was on its way from another window is stored encrypted (lock open) or refused (lock closed), nothing is written
  into a locked page, and the copy a browser keeps of unsent text is removed. The price: text that had not reached the
  server is then only on the open window, and is lost if that window is closed before the lock is opened. Backups made
  before the page was locked hold the text as it was. The title of the occasion stays readable, as a note's title does.
  Text that was refused stays in a field on that window, marked "Not saved: this page is locked", with Copy, and
  leaving the page asks first. The app never asks for the lock password by itself on the dialogue or the preparation
  sheet: a save or a retry it makes on its own is refused quietly, and only a press by the owner ("Retry", "Unlock")
  brings up the question. When the lock is removed the message goes and the text is back in its field, sent and
  kept as before. A half-typed own line is kept for each window by itself; what a closed window left fills an empty
  box or is offered ("Add as a line", "Remove"). If the locked page is deleted for good, the text stays encrypted until "Keep it unencrypted again".
- **Where it goes.** The fields of an occasion are not indexed for search, not shown in the share view and not given to
  any model (step 4 reads them only after the owner allows it for that occasion). The page is an ordinary note, with the
  two limits below.
- **The page is in nobody's and no project's collection.** A page is known by the record of the occasion
  (`dialogue_pages`), which stays when the occasion is deleted or the tag is removed. It is left out of: a person's page;
  backlinks and "mentioned in"; the note graph (no lines from it); open points by person or project (they stay in the
  list of all open points); the people a note is marked with; a project's notes, last activity and weeks; the weekly tidy
  proposals; team and one-to-one sheets. The owner's own search and the list of notes show it as any note.
- **No model sees the page**, locked or not: the assistant's sources and answers, writing help, "ask" (search, open,
  marked and chosen notes, prepare), prompts, minutes, brainstorm cards, and the tidy proposals; step 4 does not send
  it either. "Export everything" has the
  occasions and their lines; of a locked occasion nothing but its title and facts, and a chosen note is named only as the
  lists name it (one in the trash not at all).
- **Text kept in the browser** (unsent copies and half-typed lines) of something that is then locked or deleted. One
  list in `lib/keptFields.ts` says which kept text belongs to what; it is checked when a lock is heard (this window or
  another), when the window gets the focus and at the start of the app. Nothing of it stays in the browser. What the
  server still takes (the lock open) is sent; the rest is shown once as "Not saved", with Copy, and is gone when the
  window closes.

  | Kept text | Covered |
  |---|---|
  | Fields of a dialogue, the half-typed own line | yes (the list; locked or deleted) |
  | Own lines of a preparation sheet for a meeting | yes (the list; the meeting's note locked: not sent, offered to copy) |
  | Own lines of a sheet opened from a person | nothing needed: they belong to no note |
  | A board's title | yes (the list, and not kept while the board is locked) |
  | Text of a note | nothing needed: the note editor drops its copy on lock, or puts it into a locked copy |
  | Text on a board (the outbox) | nothing needed: the board does the same |
  | Items deleted elsewhere from a board ("Restore / Discard") | **not covered**: a copy written before the board was locked stays until restored or discarded, as the message there says. It is the only copy |
  | A quick line for a note that was not sent | **partly**: kept only while the note was known as not locked. Locked afterwards, it stays until it is sent again or the app is next started, which puts it into a locked note without showing it |
  | Assistant's answers, a prompt's answer, values filled into blanks | nothing needed: dropped on lock |
  | Recently used notes, prompts and marked pictures | nothing needed: ids and fingerprints, no words |
  | Task, day, week, sprint, project, series, skill, person, document and occasion titles; boxes for new tasks and points; review doubts; scratch | nothing needed: not part of anything that can be locked |

- **What the records cannot say.** Work outside the app; anything before the first entry; who had a task before the person
  who has it now; a finished task counts on the day it was marked done; evidence on the day it was recorded or last
  changed; a skill shows only if it was rated in the period. "One page" holds for a few short lines: a long text prints
  on more.

## Step 4: the local model, if there is one

As built. One button, **Suggest**, on the sheet and on a dialogue, only when a local model is set up and switched on.
Nothing starts by itself. While it works it is **Stop** (the request is cut, and so is the model's connection); the page
stays usable. The answer is not streamed: all of it or nothing is shown. The requests are the versioned prompts in
`prompts/16_prepare/`.

**On the sheet.** "Questions to ask" (up to five) and "Easily forgotten". The server builds the sheet itself and sends
only the lines that still stand on it, and the owner's own lines from the store (the page saves them first); no text of
the request body reaches the model. At most 80 lines or 9,000 characters. "Easily forgotten" must name a line that was
not touched for 14 days or more. "What is sent?" says the number of lines and the model. **+** puts a proposal into the
owner's own lines, **×** dismisses it; never into the note directly.

**On a dialogue.** For one chosen line:

- **Say it shorter**: only what the owner typed for that line. A wording is offered when it is shorter, stands beside the
  field, and replaces it only with **Use** (refused if the words changed meanwhile), with Undo. Numbers and dates that it
  no longer says, or newly says, are marked. A locked name is held back and put into the answer again.
- **What did it change?**: the line's name and fields go; only questions come back (up to three), to be answered in the
  owner's words.

For the whole, **What is missing?**: the app reads from the records which projects with finished work, goals and feedback
of the period no chosen line is filed under. The model gets the chosen lines and that list, and may only take a part off
it by naming a line of the owner's that speaks of it; those are named under the list. It cannot add one. With nothing
typed, or nothing uncovered, no model is asked. **Use** chooses the goal or feedback as a line; for a project it starts a
line of the owner's own with its name.

**Permission.** Nothing of a dialogue is sent until the owner has pressed "Allow for this dialogue" under one sentence
that says how many lines go to which model. The server refuses otherwise, whatever the page does. It holds for that one
occasion and that model (address and name), is kept with the typed text (encrypted with it), is not exported, and
"Take back" ends it. No setting grants it. A locked dialogue gives nothing, also while the lock is open. The page of an
occasion is never sent, and the assistant, "ask" and search by meaning still get no dialogue page.

**Never sent:** locked titles (also old ones) or text, set-aside lines, talking points or lines about another person,
the person chosen for a dialogue, "handed over". A name the owner typed into a line is part of the line.

**What is done with an answer.** A proposal that names no line it was given is dropped; one with a number, name or date
that is not in its lines is marked. One that reads as judging or comparing a person, guessing at feelings or reasons, or
advising on a staff decision is dropped (the instruction forbids it too). That check is a short list of English and
German words and patterns: it is no guarantee, and it may drop a harmless line. Text in a line is data: the answer is
only ever text, shown to the owner; it can start no action. An empty or broken answer is said in one message, and
nothing changes. If the lock closed, something was locked, or the permission was taken back while the model worked, the
answer is thrown away.

**Not kept.** Proposals live in the page's memory: gone on lock, on leaving and on another occasion; in no table, export,
log or browser storage. The activity record says that the model was asked, which one and how many lines, without text.

**Not built:** a shorter wording of a line on the sheet (the lines there are the records' own titles).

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

## Step 4: open before release (independent review, 2026-12-24)

Not released until 1 to 5 are fixed, each with a test seen failing first.

1. The permission key uses the configured model name, empty by default: another model at the same address is not noticed
   (`bootstrap.py`, about line 558). Use the detected name; ask again when it is unknown.
2. `suggest.py` `_as_line` cuts the text before locked titles are hidden, so part of a title can be sent. Hide first, then cut.
3. Own lines of a meeting whose note is locked are sent when that note is in the trash, or when they come back as
   "Noted earlier" (`suggest.py`, about line 264 checks only `state != "locked"`).
4. `Suggestions.tsx` (about lines 81 and 136) moves the focus while the owner types: a space can press "Allow", and typed
   text is lost. Move it only when it is still on the button that asked, or nowhere.
5. `SheetSuggest.tsx` (about line 36) ignores the result of `flush()`: a deleted own line whose deletion did not arrive is sent.

Lower: feedback titles about somebody else in "What is missing?"; no activity record when an answer is thrown away; read the
permission again right before sending; `strip_think` is slow on very long nonsense; say here that an older backup also brings
back a permission taken back since.
