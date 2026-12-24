# Project pages: one page for each stream of work (B-179)

For somebody with several streams at once (a team to guide, a model to improve, research, a review coming up). Not a sprint:
no start, no end, no points. A project is a place to come back to. Coming back after a week, the page answers in ten
seconds: **where was I, what is next, what waits for somebody.**

## Rules

- It gathers what is there already and adds no second place to keep things. Every line opens its own item.
- Nothing is made up: "Where I left off" is read from data, no AI. AI (B-180) comes later and only proposes.
- Locked notes and boards show their title as in the lists, never their text; the user's own "next step" line is ordinary text.
- Deleting or archiving a project keeps today's rules: nothing that belongs to it is deleted.
- An empty part is not shown as an empty box; the page of a new project is one line of help and one button.

## Step 1: the page, and switching

- Address `#/project/<id>`. Projects list: a click opens the page (the side panel goes; name, emoji, colour, area, archive and
  delete move to the page's menu). Dropping a task on a card stays.
- **Head:** emoji, name, area, and the kind: *Ongoing* (no percent, activity instead) or *Has an end* (done of total). New field
  `projects.kind` (`ongoing` | `outcome`), migration 0051, present projects are `outcome` so nothing changes by itself.
- **Next step:** one line of the user's own, always at the top, saved while typing (`projects.next_step`, same migration, empty at first).
- **Where I left off:** the last five things touched in this project (task, note, board), with what and when, newest first.
- **Now:** in progress, blocked, next (planned, then the first of the backlog by priority; five, "show all"). A blocked task, or one
  with an unfinished dependency, is listed under blocked and says what it waits for ("Waits for …"). Status and the day it is
  planned for can be changed in place; a new task here belongs to the project. One quiet line, "Done 12", opens the latest done.
- **Notes and boards:** the latest of each, "New note" / "New board" filed here at once.
- **Speaking:** the page's fields take words as everywhere; a voice note started here is filed in this project.
- **Switching:** `Ctrl+K` finds projects by name and opens the page; a row of the active projects at the top of the page (by name,
  so each keeps its place); keys `,` and `.` go to the previous and the next one while a project page is open, listed and
  changeable under Settings, Shortcuts (`[` stays with the sidebar).
- **All streams side by side:** a view "Side by side" on the Projects page: one column a project, with next step, in progress,
  blocked, last activity ("nothing for 12 days"). Up to four columns fit at 1366 px, more scroll sideways; on a phone one below the other.

## Step 2: meetings, people and the weeks

- A meeting or a series can belong to a project (`project_id`), chosen in its form; `+project` in quick capture works for meetings.
- The page shows the next and the last meetings with their open agenda points, and the people met in them.
- **Activity by week:** the last twelve weeks as small bars (tasks done, notes and boards worked on, meetings, time logged); a click
  on a week lists what happened. It is the material for a review, and can be copied as text.

As built, from what is recorded (nothing is guessed, and the page says so):

- Focus time is not stored, so the fourth row is **time logged**: what was added to the spent minutes of the project's tasks,
  in the week it was typed in; a later correction downwards comes off the latest earlier entries, and the weeks never
  add up to more than the task says.
- A note counts in the week it was made and each week its title or text was saved; meeting notes of the project's meetings
  count too. Boards have a record of changes from migration 0052 on; earlier only when made and last changed.
- A meeting counts when it is over and not marked skipped or cancelled. Open agenda points are the open checklist lines of
  the meeting's own note, not of its small notes box.
- A calendar import that certainly moves a meeting (the rule that moves its note) takes its own project along. A single
  meeting made repeating gives the project to the new series, so its later days have it too.
- History counts for the project a thing belongs to now. Deleted things and tasks opened again are not counted.

## Not in these steps

Sharing with others, time budgets, dependencies between projects, a wizard. Sprint stays as it is and can be hidden from the sidebar.

## Tests that must exist

- Answers in under 100 ms with 5,000 notes and 10,000 tasks: one call for the page, counted queries, no list loaded whole.
- Two windows: next step typed in both is never lost without a word (the same rules as other kept fields). Restore while the page is open.
- Lock closes while the page is open: no text of a locked item in the page, the answer or the cache.
- Archived and deleted project, unknown address, project renamed elsewhere; 390, 1366 and 1920 px, light and dark, keyboard only.
- Migration up, down and up again with data; export and import carry the new fields.
