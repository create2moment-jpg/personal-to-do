# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the project uses [Semantic Versioning](https://semver.org/). Schema changes are explicit
migrations (`ppos migrate up`); a backup is taken first.

## [Unreleased]

## [1.0.1] - 2027-01-02

- Fixed: the side menu stayed away in the Weekly review when Week had been left in Focus. The review always has the menu now,
  and in Focus a "Show menu" button stands at the top left, where the menu was.

## [1.0.0] - 2027-01-02

The first full version: planning (Today, Week, Sprint, Roadmap, Projects), thinking (Notes, Boards, Mandala, Knowledge),
people and growth, renewals, and a vault, on one computer, in one look.

- The rest of the pages have the new look: Vault, Notes, Knowledge, Task board, Week and its review, Sprint, Meetings & time,
  Insights, Settings, the project page and Today. Ten of the pages from 0.2.11 got corrections.
- Week: one toolbar row. Comfortable/Compact, Hide done and Weekend are in "Show". Each working day has a bar for how full it is.
- Sprint: the goal, what is done and what is left in one band, in the colour of the pace.
- Insights: one leading chart; what a chart counts is behind its "i".
- Vault: the six words of a new passphrase stand large and numbered, a line shows the time until it locks, what is not
  saved has an orange edge. How secrets are kept has not changed.
- Notes: two rows of controls above the list instead of five; the editor's toolbar has no box, and Improve, History, Print and
  Lock are icons with their names as a tip.
- Knowledge opens with a shelf of documents instead of the first one.
- Charts use softer colours in the dark look. With "more contrast" set in the system, fields and buttons have a strong outline.

## [0.2.11] - 2027-01-02

- Thirteen pages have a new look: Workflows, Assistant, Reviews, Backlog, Upcoming, Renewals, People, Skills, Scratchpad,
  Roadmap, Career, Projects and Boards. What matters stands large, and colour says something: a project, a state, how full
  a day is, how far a level is covered.
- New to press: the colour bar over the backlog filters by project, a day tile in Upcoming goes to that day, a renewal in the
  twelve-month line opens it, a level tile in Career goes to its expectations.
- People and Reviews open with an overview instead of the first person or the latest review.
- Everywhere: larger numbers and headings, quieter buttons, no capital-letter labels, messages in the colours of the page.
- Fixed: Undo after making tasks, a note or a mind map from board stickies failed since 0.2.9.

## [0.2.10] - 2027-01-02

- Mandala opens one box at a time, in large tiles, with the whole chart in small beside it; the whole chart is one press away.
- Steps can be ticked. The colour of a part rises with what is done, and the page says what is next. A step that is a task
  is ticked together with it, from either side.

## [0.2.9] - 2027-01-02

- Mandala (sidebar, `g z`): split a difficult topic into eight parts and each part into eight details. A part is one cell
  shown twice, beside the topic and in the middle of its own box, so both are always the same.
- As many charts as you like: they are tabs over the open one, and cards with a flower whose petals grow with the details.
- Enter goes to the next cell, the arrows to the neighbour; a pasted list fills the empty cells; one box can be opened
  large; a detail can become a task and shows when it is done; the chart can be copied as a list.

## [0.2.8] - 2027-01-02

- Notices on the Linux desktop while the page is closed, or hidden without the browser's permission: `ppos` shows them
  itself, as long as it runs. Settings → Reminders has the switch and "Test the desktop notice".
- Outside the app a reminder never names anything ("Something starts in 5 min"), also the browser's own. The details are
  in the app.
- What was said in one place is not said again in another, and nothing comes while a board is shown in the share view.

## [0.2.7] - 2027-01-02

- New tab **Renewals** (`g` `q`): subscriptions, passwords to change, licences and documents with the day they run out.
  "Renewed" moves the day on, with Undo. What comes up shows on Today and as a number in the sidebar, and a message comes
  at your own reminder time, a week before, the day before and on the day. Only names and days are kept here; a password
  itself belongs in the Vault.
- Today: when there is little width (for example at weekends, with "Day off" shown), the numbers get a row of their own;
  the progress ring no longer covers the "Edit layout" button.
- Dialogues: Enter pressed twice quickly no longer adds your own line twice.

## [0.2.6] - 2027-01-01

- Folding or unfolding the gadgets on the right counts for all pages at once, like the sidebar.

## [0.2.5] - 2027-01-01

- Both sides have the same button at the top to fold and unfold them: the sidebar to icons (key `[`), the gadgets on the right to a slim strip (new key `]`). The button stays at the top when folded; both are in the command menu too.

## [0.2.4] - 2026-12-31

- Dusk is the standard look. A browser with another palette moves to it once; what you choose afterwards stays.
- Fixed: with Dusk chosen, light mode had the see-through cards and the evening background too.

## [0.2.3] - 2026-12-31

- "Updates" is its own entry in the list of Settings, with the version you run. It was a part of About before.

## [0.2.2] - 2026-12-31

- `ppos debug` (`commands/debug/page.sh`) says why a browser shows an old page and what to do. It only reads.

## [0.2.1] - 2026-12-31

- The version is shown beside the name at the top of the sidebar; pointing at it shows the exact build.

## [0.2.0] - 2026-12-31

### Changed: a quiet terminal, and updates in the sidebar (B-194, B-195)

- `ppos serve` shows its start, warnings and requests that failed, no longer a line for each request that worked.
  `ppos logs` opens all of them to scroll through (`-f` follows them); `--verbose` shows them as before.
- "Updates" above Settings in the sidebar looks for a new version in one press and shows "Update ready" when there
  is one. As before, nothing is looked up until you press it.

### New: a warmer look, and the dark palette Dusk (B-192)

- Settings → Appearance → Dusk: plum to wine behind glass cards, a coral accent, and one colour for each goal
  and everything under it. It is a choice; the other palettes keep their colours.
- In every palette: titles and big numbers in a condensed display face, a date card at the top of Today with
  the day's objective beside it, and each top goal as one card with its sub-goals inside.
- A goal's bar marks where today is, so you see at a glance whether you are ahead of the date or behind it.
- Section labels are written in normal letters instead of capitals.

### New: goals say what is left and how to get there (B-188)

- Under a running goal: what is left, how much a week gets it done in time, and by how much it is behind
  ("2 tasks behind", 8 tasks left · 1–2 a week until Wed 31 Mar"). Works for linked tasks, a number and an estimate.
- "Plan next steps" offers the goal's open tasks for the coming seven days on your workdays, those left behind first.
  Nothing gets a day until you press Plan, and that can be undone.

### New: properties of notes and tables of notes (B-068)

- A property is a name and a type: choice (with colours), person, date, text, number or yes/no. Values are shown
  under a note's title. Nothing is made unasked; first use offers Status, Owner and Due in one press.
- "List | Table" above the notes. A folder (with its sub-folders), project or view as a table: columns, order,
  widths, sorting, grouping, filters and a "New note" row, remembered per place. Works with the keyboard.
- A value is saved on its own, never with the text. If it was changed in another window, nothing is written over it.
  Changes can be undone from their message.
- A locked note's values are encrypted with it. While the lock is shut the table shows only "Locked".
  A choice that was only made from a text, and that no open note has, is encrypted with the locked note too.
- Values are front matter in the Obsidian export and are read back on import; Export everything has a table of
  them. They are not given to search, the assistant or the model.
- Importing a vault never replaces a value a note has unless you choose "overwrite"; the preview and the result
  show each value that differs.
- Database change (migration 0056), applied at the next start after a backup.

### Changed: folders for notes are easy to find (B-186)

- The place called "Areas" is now called "Folders". A name of your own stays. Vault export and import use the
  same folder names as before.
- "New folder" stands beside "New note". The dialog makes several levels at once: type `Work / Release / Checks`.
  Levels that exist are used, not made twice. Undo removes the new folders while they are still empty.
- The list of places shows a tree with guide lines and open and closed folders. Each folder has a "+" for a
  new note or a folder inside it.
- An open folder shows its path on top and its folders before its notes. An empty folder says so.
- "New" in Notes is now "New note".

### Changed: starting, stopping and the port

- The port is now a preference. When another program holds it, the app runs on the next free one, says so and
  opens the browser there. While the app already runs with your data folder, a second start opens that one.
- New: `ppos status` and `ppos stop`, which find the app on whatever port it runs.
- `ppos serve` upgrades the database itself, after a backup, in one step: if it fails, the data stays as it was.
  `PPOS_NO_AUTO_MIGRATE=1` refuses instead.
- `ppos migrate up` and `down` are refused while the app runs. One lock per data folder keeps a second server out.
- `ppos demo` fills the demo folder even when `PPOS_LOCAL_DATA_DIR` names your own data.
- `ppos update` in a terminal does nothing while the app runs, and says how to stop it (`ppos refresh` stops it itself).
- `-h` and `--help` only show help, for every command; unknown options are refused. `ppos -V` works.
- The installer says when `ppos` in your terminal is something else than this copy.

### Fixed: the small window after unlocking elsewhere

- A locked note open in the small window shows again after the lock is opened in another tab or in the app. It could stay
  covered; what had been typed was saved.

### Added: prepare for a review or development dialogue (B-180)

- **Reviews → Dialogues**: an occasion with a date, the period it looks back on, and optionally a person and one of your
  reviews. Also from the preparation sheet of a meeting and from `Ctrl/⌘+K`; Today shows it two weeks ahead.
- **What the period holds**, by project or by goal, each line with its source: goals, finished work (counted per project,
  the starred and largest ones first, "Show all"), the weeks as small bars, skills then and now, feedback notes, evidence,
  what you handed over. It says what it cannot know.
- **What I bring**: you choose the lines, order them, and write what each changed, what you learned and what you want
  next; below, what to ask and what to agree on. Nothing is chosen for you. What you type is kept until you delete it.
- **Make the page**: one ordinary note, added to and never written over, with Undo, Copy as text and Print. A line you
  removed from the page is not written again unless you tick it. The next dialogue of the same kind with the same person
  starts with what was agreed and what became of it.
- Locking the page encrypts everything typed for that dialogue with it.
  Nothing typed for it, or for the lines of a meeting's preparation sheet, stays in the browser once locked.
- The page is not listed on a person's or a project's page, in backlinks, mentions or the tidy proposals, and is not
  given to the local model. Your own search finds it.
  Nothing is made of it for the model or a board; only a line under "Agreed" becomes a task, by your own click.
- Database migration 0055 (`ppos migrate up`).

### Added: prepare for a one-to-one or a team meeting; tasks that are with somebody (B-180)

- A task can be **with somebody** (a person of the People page). It stays your task in every list and count. Set it in the
  task's details, with **With…** on its card, or in quick capture with `with:Sam` (`with:Sam_Miller` for two words). A name
  that nobody or two people have is asked about, never guessed. Saying "hand this to Sam" offers the same as a chip.
- The card shows the name. The person's page has **With …**: what they have, since when, the last change, late first, and
  what was finished in the last four weeks. Backlog and board have a filter **With somebody**. Search (`person:`), export
  and import know it.
- Fixed: a long text field open in two windows could double on every save while both were typed in (task description and
  notes, the day and week review, sprint notes, talking points, review texts). A text already held is not added again.
- **Prepare** (on a meeting, a person, and in `Ctrl/⌘+K`) opens one sheet: last time, what is open between you, what
  happened since, what to say. A team meeting is shown by project, then by person. Every line opens its source and can be
  left out. **Put into the note** writes the chosen lines into the meeting's own note: added to, never written over, with
  Undo. Your own lines on the sheet are kept until they are in the note, and leave the box only once they are in it; what
  was noted for a person, or on a meeting that is over, shows later where the same people are; lines typed before
  somebody was added to a meeting stand apart and are used only if you say so. Of a locked note only the title is read, and
  it is not chosen by itself. A meeting whose note is locked has no box: write in the note.
- A team meeting's sheet is fit for a shared screen: no talking points, no jottings, no "late", nothing from a one-to-one.
  What was noted earlier shows only for the same people. A line you took out of the note comes back only when you add it.
  "Export everything" has your own lines, not those of a meeting whose note is locked.
- **Prepare** takes the place of **Prep 1:1** on a person's page, and is on a meeting in the Week view too.
- A meeting with one other person stays a one-to-one when it belongs to a project, with one part for the project: its next
  step, what is blocked, what changed. **Understand** in quick capture keeps `with:` and a handover you said.
- Database migrations 0053 and 0054 (`ppos migrate up`).

### Fixed: a restore in the app no longer deletes your own files in the data folder (B-182)

- Files and folders that you keep in the data folder yourself are in no backup. A restore in the app, or Put back, removed
  them together with the folder it had moved aside. **Now they are put back where they were**, also your links, what you
  keep in `exports/` and empty folders; the same after `ppos restore`.
- Where that is not possible (the name is taken in the restored data, another disk), the moved-aside folder stays. You are
  told, and Settings names the files, also before you delete that folder. A folder with a mounted disk inside is never
  deleted.
- **Put back** no longer lets a browser in again that you had removed since the restore, and the API token stays the present one.
- Lost files from an earlier restore are not in the safety backup. Look for them in other backups of your disk.

### Fixed: what a crash left in your own scratch folder is removed (B-165)

- With `PPOS_STAGING_DIR` set, an unencrypted archive left there by a crash during a copy, backup or restore is now
  removed at the next start. The folder may be shared: each installation removes only what it can prove it made and that
  no running process uses. Folders used earlier are remembered.
- Everything else is left alone and named in Settings → Backup & restore: what it is, where, and that you may delete it.
  That includes leftovers of earlier versions; look there once.

### Changed: quicker with years of data (B-176)

- **Today** and the **board list** show their first rows at once; the rest follow a moment later. Counts, "Move all" and
  printing cover every row, as before.
- A large note that holds something the editor keeps as written **opens sooner**.
- Dates and times in long lists, the unlinked mentions of a note with much code, and the **backup** are quicker. A backup
  is a little larger (about 1% on the test data); old and new backups open as before.

### Added: a saved prompt on the open note; templates that ask (B-134)

- **Run a prompt on this note** (Improve menu, `Ctrl/⌘+K`, `/`): pick a page of the Prompt Book, fill its blanks, and your
  local model runs it on the selection or the whole note. The answer is a proposal: replace the selection, insert below,
  make a linked note, copy, try again or discard. One Undo takes an applied answer back.
- A locked note is never given to the model, what is locked elsewhere is taken out of the text, and nothing of an answer is
  kept when the lock closes while it is being written.
- A **template with blanks** (`{{who}}`) asks for them before the new note is made or the template is inserted.
  Cancel makes nothing; a blank left empty stays in the note. `/template` now asks too.
- The blanking of locked names for text that comes back (drawing from words) now also covers a title inside a link address.

### Added: meetings, people and the weeks of a project (B-179)

- A **meeting or a series can belong to a project**: chosen in its form, or with `+project` in quick capture (`meeting:`
  and `call:`). One changed day of a series can have its own; the others follow the series. Export and import carry it.
  Deleting a project clears it and deletes nothing. A calendar import that moves a meeting keeps its project.
- In `meeting:` and `call:`, a `+word` that is no project stays in the text ("call: Priya +Ben").
- The project's page shows the **next and the last meetings** with the open checklist lines of their notes, and the
  **people** met in them.
- **Activity by week:** the last twelve weeks as small bars (tasks done, notes and boards worked on, meetings held, time
  logged on tasks). A click on a week lists what happened; "Copy as text" for that week or all twelve.
- What the bars can and cannot say: notes count every week they were made or changed; **changes to boards are recorded only
  from this version on** (before it: the week a board was made and last changed); time is what you entered on a task, in
  the week you entered it, and a later correction downwards comes off the latest entries (the focus timer is not saved); a meeting counts unless it is marked skipped.
- Dropping a task on a project says where it went and can be undone; "New board" on a project's page cannot leave an
  unfiled board behind.
- **Database**: migration 0052 (`ppos migrate up`; a backup is taken first).

### Added: a page for each project (B-179)

- A click on a project opens **its own page**: the line **Next step** in your own words, **Where I left off** (the last five
  tasks, notes and boards touched), **Now** (in progress, blocked with what it waits for, next; "Done" behind one line),
  and its notes and boards with "New note" and "New board". Tasks change status and are planned for a day right there.
- A project is **Ongoing** (its activity is shown, no percent) or **Has an end** (done of total). Projects you have
  already are "Has an end"; a new one is "Ongoing" unless you say otherwise.
- **Switching**: Ctrl+K finds a project by name; the row of projects at the top of a page, in a fixed order; `,` and `.`
  go to the previous and the next one (changeable under Settings, Shortcuts).
- **Side by side** on the Projects page: one column a project with next step, in progress, blocked and last activity.
- Name, emoji, colour, area, kind, archive and delete are in the page's **⋯** menu; the side panel of the list is gone.
- A voice note started on a project's page is filed in that project.
- Looking around a board no longer counts as a change of it.
- **Database**: migration 0051 (`ppos migrate up`; a backup is taken first). Export and import carry the two new fields.

### Added: dates said aloud in quick capture (B-178)

- Say "tomorrow at three thirty for 30 minutes" or "morgen um halb vier" and quick capture shows what it read as chips,
  English and German ("tomorrow", "next Monday", "next week", "in 3 days", "December 15", "on the 5th"), each removable. Which half of the day is asked, never guessed. The box keeps your words until you
  save, and they stay with the task as its description. Typed text is read exactly as before.
- On a phone the capture line has a row of its own; the voice sign no longer covers an open gadget dock.

### Added: voice notes (B-178)

- Talk for up to **10 minutes**, with Pause: from Ctrl+K (**Voice note**), from quick capture, or by holding the microphone.
  Words appear **while you are still talking** (the sound is cut at your pauses), so a long note is ready seconds after
  Stop, then one note lands in the Inbox, titled from its first words. A part that was not
  understood shows as **[not understood]**.
- The recording is kept with the note only when you tick it (off at first).
- A voice note begun over a locked note or board is as locked as it: while the lock is closed it only says that it waits,
  and it is saved as a locked note once the lock is open.
- It pauses on the Vault page. While a board is presented its sign shows only the red dot, the time, Pause and Stop.
- Nothing is lost: it goes on when you change page, ends and is kept on "Lock now", asks before the page is closed, and if
  the engine or the save fails the sound stays with **Try again**, **Save recording** and **Copy words**.

### Fixed: a restore cut short by a kill or a full disk

- When writing fails after the folders were already swapped, the restore is finished and says that the restored data is in
  place. Before, it said that nothing had changed.
- After a crash during `ppos restore`, the set-aside folder is no longer marked as covered by an older safety backup.
- Where the data folder is a mount point, recovery and Put back remove the emptied folder only when it is really empty.

### Fixed: the old setting name `LOCAL_DATA_DIR` is not passed over in silence

- When only `LOCAL_DATA_DIR` is set (environment or `.env`), every `ppos` command and the installer stop and name
  `PPOS_LOCAL_DATA_DIR`. Before, another data folder than the one meant was used.

### Changed: `ppos restore` shows what it replaces, asks, and can be undone

- It prints the data folder and the backup with their numbers of notes, boards and tasks and the last change of each, and asks
  you to type `yes`. `--force` prints the same and does not ask.
- It refuses while the app is running with that data folder. The mark left by a crashed app does not block it.
- New: `ppos restore --undo` swaps back to the data from before by renaming folders; nothing is deleted.

### Fixed: a restore in the app could end the program while work ran in the background

- A restore or Put back now waits for reading a document, extracting facts and updating the search index to finish with the
  database. When they do not finish in half a minute, it says so and changes nothing.

### Fixed: “Put back” could lose the newest changes

- The newest changes of a database can be only in its log (`-wal`). Put back removed that log, so they were lost when the log
  had not been folded in, for example while another program had the database open. The log is now folded into the database
  before a folder is moved or used, and it is never removed.
- When a log is damaged so that changes cannot be read, the app and `ppos restore` say so and keep a copy of the log.

### Fixed: the data restored from outside while the app runs

- The app notices it and forgets what it kept about the old data, as after a restore in the app: it locks again, Undo and
  search words are dropped. If that fails it says "Stop Personal OS and start it again" and serves nothing until it works.
- A note or picture is never encrypted with the password of the data that was replaced, and no picture or file of the
  restored data is removed on the word of the old one.
- "Restoring — try again in a moment" no longer stays for ever after a restore that was killed.

### Fixed: a note locked elsewhere no longer takes your keyboard (B-172)

- When a note is locked from another window or device while you type in it, the password box does not open by itself any
  more. The note gives way to the locked panel with its **Unlock** button, what you typed waits in the page and is saved
  after you unlock, and the letters still coming do not run shortcuts.
- The same holds for a board that is locked elsewhere: it gives way to its locked screen.
- Leaving a locked note while what you typed waits says so on the screen you go to, until it is saved.
- When the lock is opened in another window or device, waiting text is stored at the first notice of it.
- **Ctrl+S** and **Lock** on a note that turns out to be locked say "This note is locked: unlock to save".

### Added: one microphone for the whole app (B-178)

- Speak into **any plain text field**, not only notes, the Scratchpad, quick capture and the Draw box. Hold **Ctrl+Shift+Space**
  (changeable under Settings, Shortcuts) or press the microphone in the gadget dock, on a phone in the bar. With no field
  focused, quick capture opens with the words in its line; nothing is saved before Enter.
- The words now **go in at once**, and one Undo takes them back. Settings, Notes, **After speaking** brings back "Show me
  first". They are shown first anyway when you left the field or moved the cursor while speaking.
- One recording sign everywhere, with the time, a level bar, Stop and Cancel. Never on password, number or date fields,
  the Vault page, the unlock box or a share view.

### Added: voice set up with one click (B-178)

- **Settings → Notes → Speaking → Set up voice** (or `ppos voice install`) adds a speech engine and model that run only on
  this computer: about 500 MB once, with progress and Cancel. German and English are recognised by themselves. whisper.cpp
  keeps working.
- **My words**: names and terms the engine should prefer ("Lidar", "Punktwolke").
- A long recording comes back piece by piece; a voice note may be 10 minutes. A part that was not understood is said, not
  silently dropped.
- The engine is no dependency of the app: installing or updating never fails because of it.

### Fixed: Enter in “Add a picture” is never dropped

- While the page is covered after "Lock now", nothing locked is read or printed beneath it, shortcuts do nothing, the small and presenter windows are covered too, and the cover goes by itself once the app has locked. Closing "Read it" while the password is checked no longer leaves the lock open.
- **Enter** or **Add** pressed while the box still looks up where the picture can go is remembered: it says “Adding…” and adds
  when it knows. **Escape** gives that up. If the chosen place changes while the rest arrives, nothing is added until you
  press Enter again.

### Fixed: “leave site?” for everything only the page holds

- Closing or reloading now also asks while a pasted picture waits in **Add a picture**, while a picture is on its way to a
  board, and while a picture has marks that are not saved yet.
- One place (`lib/unsaved.ts`) now decides this for the whole app, instead of a listener per screen.

### Added: your own keyboard shortcuts (B-159)

- **Settings → Shortcuts** lists every action with its key, also the commands of the command menu that had none, in groups and
  with a search. Click a key and press the new one; two keys one after the other (`G` then `V`) work too.
- A clash is said at once and names the other action: swap, take the key, or choose again. One action or all of them go back to
  the default. Keys the browser or the desktop keeps for itself are refused with the reason.
- The shortcuts dialog, the command menu, the sidebar and the board tools show your keys. No default has changed. Stored with
  the workspace settings, so they are in backups.
- A single letter does nothing while you type in a field or the editor. **Shift+1** ("fit everything" on a board) now works on
  keyboards that send `!` for it.

### Fixed: several messages at once, and small things around them
- A stack of messages opens with a tap or click, scrolls when there are many, and says "n more"; the keyboard and a screen reader
  reach every one. The closing cross is larger (44 px to touch on a phone).
- A kept line is said once when its note is locked. Locking says at once when it waits for text typed earlier.
- Spoken words go to the end of a note that was never clicked into, as a paragraph of their own.
- Minutes: an address shows and opens exactly what was typed (no backslash, no formatting, no disguised link or picture).
- A note renamed to a title no link can hold (`[`, `]`, `|`, `#`) leaves the links as they were and says so; the next rename takes
  them along.
- The same for boards, and only for links that meant the renamed note or board: one written later, or after another got the old
  name, stays as it is. A board renamed like this before this update keeps the old name in its links; correct those by hand.
- Nothing about a locked note or board is remembered for this: a locked board's links that stayed old are corrected by hand.

### Fixed: very long lines with many marks no longer hold up minutes and previews

- A long line with thousands of `**`, `_`, backticks or spaces (a pasted log, a drawn line) took minutes when its meeting minutes,
  its open points or its preview were made: 200 KB up to two minutes. Now well under a second. What comes out is the same.

### Fixed: a page left open over a restore could still save into it for some seconds

- A page noticed a restore done elsewhere only within about 5 seconds. Now each page tells with every save which state of the data it
  was loaded from, and the app refuses a save from before the restore. Nothing is written; your text is kept, the page says so and
  offers to reload, as before. This also holds for the last save of a page that is being closed, for uploads and for a restore from
  the command line. Scripts are not affected.
- `ppos restore` while the app runs: a save that meets the restore half-way is refused too, never told "saved" and never put into the
  restored data. The command says that the app is running, that open pages will ask to be loaded again, and to start the app again.
- A page left open notices also when the app now shows another data folder.
- A restore that fails and is undone no longer makes open pages ask for a reload for good.
- A captured line that was refused because of a restore is offered as "not saved" instead of "may not have been saved".

### Fixed: a locked note's picture or file could stay readable
A picture or file whose address was not written the usual way (`x\.png`, `x%2Epng`, `&#46;`, `./`, raw HTML and the like, typed or
pasted) was not seen when locking: it stayed readable with the lock closed, and locking did not say so. Every way of writing that
opens the file now counts, for open notes too (so what they show stays open). At the next unlock, what was locked before is
encrypted, after a backup. Until then it stays readable, and older backups and that one keep it so.

### Fixed: “Lock now” in a page from before a restore
- "Lock now" works in a page that was open before a restore. It hides what is readable at once and says when the app could not be locked.
- The new board made from held changes after a restore keeps pen strokes, pictures and speaker notes, names what it could not keep, and a cut connection no longer leaves empty unlocked boards.

### Fixed: a row of stars in a note could stop the app

- A divider of about 40 or more stars or underscores in one line (as in a pasted log) kept the app busy for minutes or longer when
  the notes list, a save or the open points read it. Such a line is now read at once.

### Internal: web types for most calls that answered with a plain dictionary (B-095)

- Habits, checklists, people, backups, tasks in bulk, roll-overs, the calendar, meetings, boards, notes, the lock,
  the model server, the scratch pad lists and more now have declared answer models, so the web app's types for them
  are generated. No answer changes. Request bodies in `lib/api.ts` are checked against the server's models.

### Fixed: Stop now stops the model

- Text typed into a locked note or locked board that was not yet saved when data was restored is no longer lost without a word: the page says it still holds it, and after the password of the data as it is now it can be read, copied, or kept as a new locked note or board.
- **Stop**, closing a panel that was waiting, or closing the tab now closes the connection to the local model within about two
  seconds, also while it is only thinking and for answers that arrive in one piece. Before, a model could go on for up to an hour.
- While the model is at work the seconds are shown (Ask, Draw from words, Ideas, minutes, Improve).
- Draw from words: half a stand-in for a locked title no longer leaves a stray bracket. Your own text holding `\u27e6` no longer
  makes the model's answer unreadable.
### Fixed: the screen of a deleted board could lose text

- "Restore as a new board" after a reload knows only what you changed since the last save, and says so. The words of an arrow or a
  comment whose items are gone now come on stickies. This browser's copy goes only when everything has arrived; if not, that is said.
- "All boards" on that screen keeps this browser's copy. Only the new "Discard my changes" removes it, after asking once.
- A copy left by a tab that was closed is offered there too.
- Text typed before a board was locked no longer lands on an ordinary new board: if the deleted board was locked, the new one is
  locked too, after your password. When the app cannot know that (deleted for good), it says so and offers the locked board first.
- "Restore this board" on a locked board with the lock closed goes on to the password instead of still saying "deleted".
- The new board gets the name of the deleted one.
- The same when the board was open here without a lock, and was locked and deleted elsewhere: the page asks about the lock when it
  finds the board gone and again when you press the button. The new locked board is made in one step, never unlocked for a moment.
- If this browser cannot keep a copy (storage full or blocked), the screen says so, the text waits in the page when you leave, and
  closing the page asks first. "All boards" says how to come back to a kept copy, and the app reminds you when it starts.
- Pictures whose file is gone are named when a new board is made.

### Fixed: "(locked)" could end up in your own text

- A `[[link]]` to a note that does not exist yet was shown to the model as "(locked)", and a proposal could save it that way. A link
  is now blanked only when it names something locked.
- A line or item the model writes that names something locked is left out of what it proposes, and that is said. No stand-in for a
  locked title is saved from a proposal, also when the model changes it a little. What you save yourself is never checked, so
  locking and saving a board cannot fail over it. The weekly review workflow says when points were left out.
- A number in a stand-in no longer counts as a source for a drafted review.
- Draw from words: your own words (such as "Hidden1") are no longer replaced, and two lines are never taken for one locked title.
- A title of only unseen signs counts as empty. A model that is too slow is now said to have taken too long. Improving a long prompt
  is limited by how long nothing arrives from the model, and a prompt too long to be improved is said before the call.

### Fixed: locked titles stay away from the model everywhere several things are sent

- Plan my day, review drafts, brainstorming, drawing from words, minutes summaries, the note tidy-up and search by meaning now blank
  the titles of locked notes and boards in what the model is given. A drawing gets its own labels back.

### Fixed: a model server cannot keep the app reading

- What is read from the model server now has an end (an answer: 32,768 characters; lists and search vectors have their own limits),
  also when it only trickles. A longer reply is refused with a message, not cut.

### Fixed: locked titles are blanked for the single question too

- **Ask** on the Assistant page now blanks the titles of locked notes and boards where they stand in open text, before the model
  sees it (as Ask and prepare does). What you are shown is unchanged.

### Fixed: Stop on "Improve" stops the model

- Leaving or stopping while a prompt was being improved did not reach the model: it went on writing to the end and a suggestion was
  stored that nobody had waited for. It stops now, and nothing is stored.

### Added: ask in your own words, and let it prepare steps (local model only)

- The Assistant has one box to ask in. With Ask and prepare on, **Ask** looks things up (slower than the single question on a small
  computer: at least two model calls); **Search** stays, and **Plan my day** is a chip under the box. Switched off, Ask works as before.
- **Ask and prepare** on the Assistant page (and `ask …` in Ctrl+K): the local model looks things up itself (search, tasks, a note, a
  board, meetings, the week, open points, marks). Each lookup is shown as it happens, the answer links what was really looked up,
  claims without a source are marked, and **Stop** stops it.
- **Plan my week**, **Prepare a meeting** and **Tasks from a note** give one list of steps. Change, untick or remove any; nothing changes
  until **Do the ticked ones**, and one **Undo** takes back what you have not changed since. The load per day, before and after, is
  counted by the app. When the model gives nothing usable for the week, the app offers its own order and says so.
- Only steps tied to a line of a note or to a task come ticked; new tasks and notes the model thought of are yours to tick. **Undo**
  never takes back what you typed since: a changed note keeps its text and only the task and its link go.
- Something locked, or the model moved off this computer, while it works: nothing more is sent and what it wrote is thrown away.
- Locked notes and boards, the vault and scratch pads are never read, locked titles are blanked where they stand elsewhere, and a
  model that is not on this computer is refused. One switch in Settings → Local AI turns it off. So far tried with the test stand-in
  only, not with a real model.

### Fixed: Undo of a line added to a note answers at once

- "Undo" on "Line added" took the message away and showed nothing until the server had answered, which could take
  several seconds. "Taking the line out…" is there at once now and becomes the answer.
- When the answer is lost it no longer says "Not undone": the line may have been taken out, and the message says so.
- "Undo" after adding text to a note says when the app is not answering, instead of staying silent.
- The other Undos that can take a while do the same now: moved text, added text, what a board's stickies made, and a
  mark set back (which also says when it worked). Their answers offer "Open" where there is something to look at, and
  a lost answer is never called "not undone".
- After about eight seconds the waiting message has a "Close" button; the answer then comes as a new message.

### Fixed

- Free up space: a picture whose name stands behind an invisible NUL sign in a text (only pasted data or the API can
  bring one) counts as used.

- The lock closing (idle time, “Lock now”) no longer disturbs typing in an ordinary note: it was made
  anew mid-word, the cursor was lost and the next keys acted as shortcuts. Only locked things leave
  the screen. A conflict's banner and choice stay, and a copy of kept text has the note's name.
- “Not locked” goes once the lock closes or the note is locked, and shows no picture addresses. With a
  conflict open, Lock says that a choice is needed first.
- On a phone-sized screen messages stand above the bottom bar; they covered its buttons.

- **What you said is no longer lost without a word.** Words you did not insert yet wait for their note, pad, capture box
  or board: click another note, or leave while it records or while the words are being made, and a message says so, with
  Show and Discard. Closing or reloading the page asks first. When turning speech into words fails, the recording is kept
  to try again. Words for a locked note are not readable while the lock is closed, and are there again after. All of this
  is kept only until the page is closed, never stored.
- What you said for a note, board or pad that was deleted meanwhile: Show opens it in a box to read, copy or make a note
  of. If the note was locked, the box needs the lock open and the new note is locked.
- A board left open while a backup is restored in another window no longer writes into the restored data. It says so, and
  what you drew or typed is put back after the reload, or into a new board if the restored data does not have this one.
- A long pasted log full of brackets no longer makes the app stand still when backlinks, people or lists show parts of it.
- Search right after typing: a new word is found as soon as its note is saved, without typing it again.
- A file with brackets in its name (`Budget [q3].xlsx`) shows as its name in minutes, note lists, mind maps, search
  results and backlinks, not as an internal address.
- `1920x1080` and `AB12x34` stay as you type them (the x became a ×). Older text with a × is found with an x too.
- Enter with the cursor inside the name of a file in a note starts the new line after it; it made two files of one.
- After a backup was restored in another window, an open note says so and that your text is kept, not that Personal OS
  could not be reached.
- Locking a note names every line that was kept as a locked copy, also when there are several or the lock then failed.

- A marked-up picture that did not get into its note (the lock closed, or you kept your text as a
  copy) is now said in a message that stays until you close it, with Open: the note still shows the
  unmarked one. It is said again after a reload; for a locked note, once it is unlocked.
- Unlocking in one window is noticed in the others within about 3 seconds (it was up to 15), so text that
  waited for the password is saved sooner.

- A locked note whose lock closed while “This note changed somewhere else” was showing: “Load the new
  version” no longer empties the note (a marked-up picture could then be saved as its whole text). Your
  text and the choice stay, and it asks you to unlock. “Compare” asks too.
- A picture marked up more than once before loading the other text: the original no longer stays in
  sight. With the same picture twice in a note, the one you marked is replaced, not the first.
- “Lock now” in one window takes a locked note that is open in another window off the screen at once.
  It could stay readable there for up to 15 seconds.

### Added: free up space

- **Settings → Backup & Data → Free up space**: where the space goes, and on request the pictures and files that nothing
  uses, with previews. Nothing is ticked and nothing is removed by itself; what you tick is removed after a second
  question, and whatever is used again by then stays and is named. A file is offered only when nothing has used it at two
  looks at least a day apart and at most two days apart; the app looks by itself once a day when idle, after the daily backup. A long removal goes in
  portions, so saving goes on meanwhile, and a file that cannot be deleted is named and does not stop the others.

### Fixed

- Boards renamed (B-157): a name is saved when the field is left or with Enter, so a half-typed one
  never strands a link; links that could not follow do at the next rename, and the message says why.
  An open note takes a rename without a conflict, with unsaved words and Undo kept. Links in code
  stay as typed. A drawing restored under a locked note is locked, or said not to be.

### Fixed

- Drawings in notes (B-157): locking a note asks about its drawing and says what stays open; a
  renamed board keeps its links in notes, however the drawing was left; a selection made while the
  board is being created is not replaced; a save that never answers no longer keeps the drawing
  open; Escape closes it after drawing too; a lost answer makes no second empty board.
### Fixed

- Vault, sync with Git: a passphrase changed at the very moment a sync was running made the app ask for
  “the passphrase of the other computer” again and again. The new one is now sent. Nothing was lost.
- Settings → Backup & Data on a narrow screen: the text about daily backups has the full width. Week
  view: “+ Meeting” in today's column is no longer cut off.
- A lock that is closed in another browser, or over the API, is noticed by every open window within a
  few seconds (it took up to 15): what was open leaves the screen and copied items of a locked board
  can no longer be pasted.
- An SVG pasted, dropped or picked into a note is kept as a file and said so (it was added without a
  word); it is never shown or opened in the app. Where no file can be kept (boards, pads, a mixed
  paste outside a note) the reason is said, and a file dropped on nothing no longer makes the browser
  open it in place of the app.

### Fixed: you are told where a kept line went

- "A line typed for a locked note was kept as a locked copy" has an Open button now, also after the page was closed
  before it could say so: the next start says it once.
- A line that had arrived although no answer came says "It was added after all", with Open. The old "No answer came"
  message goes away, in every window.

### Fixed: a mind map preview of a note that gets locked

- "Make a mind map" left the branches of a note on screen when the note was locked in another window while the preview
  was open. The preview closes now.

### Fixed: a page that goes away is not an error in the log

- Closing or reloading a page while it was still loading could write `RuntimeError: No response returned.` with a long
  traceback into the server log. It is one short line now. Other errors are logged as before.

- Boards renamed (B-157): a name is saved when the field is left or with Enter, so a half-typed one
  never strands a link; links that could not follow do at the next rename, and the message says why.
  An open note takes a rename without a conflict, with unsaved words and Undo kept. Links in code
  stay as typed. A drawing restored under a locked note is locked, or said not to be.
- Locked notes that may hold an old board name are mentioned once. A locked board's unsaved name
  says why it is not kept in the browser. "Mark up picture" no longer says "Saved" when the note was
  not, and loading the other text keeps the new picture.

### Fixed

- Drawings in notes (B-157): locking a note asks about its drawing and says what stays open; a
  renamed board keeps its links in notes, however the drawing was left; a selection made while the
  board is being created is not replaced; a save that never answers no longer keeps the drawing
  open; Escape closes it after drawing too; a lost answer makes no second empty board.


### Fixed: what goes to the local model never passes a proxy

- With a proxy set for the whole computer (`http_proxy`, common in offices) and no exception for `127.0.0.1`, the text sent to the
  local AI went to that proxy. Now the app talks to a model on this computer directly, always. If a model server sends to another
  address, this is not followed any more: the API key would go along.

### Added: a drawing inside a note

- **/ → Drawing** in a note makes a board, puts a link to it in the text and opens it right there; "Back to the note" or Esc
  closes it. The note shows its picture, and the board says which note and home it comes from.
- In a locked note the board is locked from the start. Taking the link out of the note never deletes the board.

### Added: mark up a screenshot (notes and boards)

- **Mark up** on a selected picture: crop, black out, box, arrow, numbers that count on, and words. Saving makes a new picture that takes
  its place; what was blacked out or cut off is not in the new file, and nothing of the old file's metadata is.
- The original stays stored, and the dialog says so. **Remove the original for good** deletes it (asked once), only when nothing but
  this note's or board's own history uses it.

### Fixed: text left on the way

- Quick capture: closed while what you entered was still being saved, it is offered again at the next start (**Open** puts it back
  in the box). Sent once more, nothing is made twice. Only **Throw away** drops it. A line for a note is kept only once its note
  is known not to be locked; until then the browser asks before closing. A line the server never answered about can be lost if
  the browser crashes then. A kept line is offered only in the workspace it was typed in. Locking its note turns a kept line that
  did not arrive into a locked "unsaved copy"; words for a locked note leave the screen when the lock closes. A line put away like that is never also written into the note,
  and the other windows drop it.
- A locked note open in the small window follows changes made elsewhere. Two pages that crashed with the same text leave no extra
  copy. A locked note says when earlier text is waiting. The cursor stays in its line when lines are added above and below at once.

### Improved: a limit for copies in a second place is safer

- **Two computers that write into one folder** no longer count or delete each other's copies: the file name now holds a mark of the
  computer. In a synced folder, copies made before stay until you delete them yourself.
- **In a synced folder at least three copies stay**, and an old one goes only with a later copy, after the newest was read again.
- Restoring a file that is empty, cut off or not fully downloaded says so.

### Added: copies in a OneDrive folder, and a warning about data in synced folders

- **Copies in a second place** can go into a OneDrive folder that a program on this computer keeps in step (Office 365 too). It finds
  likely folders, you pick. The copies are always encrypted; Personal OS does not sign in and says that it cannot see whether a copy
  arrived. Not tried with a real OneDrive yet. Steps for Linux: docs/data-and-backups.md.
- **Settings and `ppos doctor` warn** when the data folder lies in a folder of OneDrive, Dropbox, Google Drive, iCloud or Nextcloud,
  which can damage the database, and list the steps out of it. Nothing is moved by itself. The same for the folder of the daily
  backups (`PPOS_BACKUP_DIR`), because those are not encrypted.

### Changed: saving is quick with years of data

- Saving a note, task or board no longer reads the whole search index to find its old entry. With 25,000 notes and tasks a save takes
  about a third of the time, and renaming a note that 230 others link to 0.4 s instead of 3 s.
- Schema 0049: back up, then `ppos migrate up`.

### Added: speaking instead of typing

Off at first. Needs [whisper.cpp](https://github.com/ggml-org/whisper.cpp) and a model file on the computer; the app
downloads nothing ([steps for Linux](docs/speaking.md)). Only put model files you trust there. No migration.

- **Settings → Notes → Speaking**: what is missing, **Try it**, the language (recognised, German or English).
- A microphone button in notes, the Scratchpad, quick capture and the **Draw** box of a board, or hold **Ctrl+Shift+Space**. While it records it
  says so, with the time; two minutes at most; **Esc** drops it.
- What was heard is shown first. Correct it, then **Insert**: it goes in at the cursor as if typed, and one Undo takes it
  back. Nothing is put in by itself.
- **Cancel**, **Esc**, leaving the page or closing the app stops the program at once; one recording at a time.
- The app's pages may use the microphone, never the camera or your location. Local tools (speech, OCR) see none of the
  app's settings or keys.
- The sound goes only to PersonalOS on your computer and is not saved or logged. Locked notes: only while the lock is
  open. Never in the vault.

### Fixed: the Scratchpad never comes back with everything selected

- After Ctrl+A in the Scratchpad and a visit to another page, the whole text was still selected, so the next key replaced it. Now
  only the place of the cursor is remembered.

### Added: files with a note

- Drop or paste any file into a note, or choose it with `/file`: up to 50 MB, shown as a chip with its name and size. A click
  offers **Save a copy**, and **Open** for a PDF, a picture or plain text. Nothing is opened or run by itself.
- A file of a locked note is encrypted like its pictures. Files are in backups and in the notes export, and the import brings
  linked files back. "Export everything" holds them too, locked ones only when you ask. The app never removes one.
- A notes export that is more than one import takes (2 GB, 5,000 notes, 200 MB of text, 2 MB a note) now says so, and how to
  import it in parts.
- What a killed upload left half written is removed at the next start.
- SVG, HEIC and other pictures a note cannot show are now kept as files instead of being refused.

### Added: minutes of a meeting

- **Minutes** above a meeting's note makes a clean text from it: title, date, people, decisions, open points with who and until
  when, taken from the headings and marks. Change it, then copy it for an e-mail (with formatting or as plain text), save it
  as a file, or keep it as a new note. Nothing is sent.
- With a local model, **Propose a summary** suggests a few lines, each shown with the note's lines it rests on, to accept or
  drop one by one. A line is shown only when its words stand in the note's lines in the same order and it says "not" as they
  do; it can still be wrong. At most five lines, with Stop while the model works. Not offered for locked notes.
- German headings (Beschlüsse, Offene Punkte, Aufgaben, Nächste Schritte, Teilnehmer …) and dates ("bis Freitag", "fällig am
  12.01.2027") are read too. The dialog lists the lines that are not in the draft, each with Add. Only web and mail addresses
  go into the copies.

### Changed: "Back up now" checks the backup

- The new file is read back from the disk and compared before it counts as a backup, an encrypted one by opening it with its
  passphrase. A file that is not the same is thrown away, and you are told.
- When the database itself is damaged, "Back up now" says so and makes no backup, as the daily one does. Older backups stay.
  `ppos backup` in a terminal still copies what is there.

### Added: a home for your boards

- **Every board shows a small picture of itself,** in light and dark. It has boxes, lines and colours, no typed text (pen strokes are drawn, so handwriting on an open board can be read); a locked board shows a
  lock and its title, never a picture, and its words are not found. Before a board is locked, copies and templates made from it are
  named (they stay readable) and can be opened.
- **Star, search, sort and file.** Starred boards come first; search looks in titles and in the text on boards; **Move to…** files a
  board under a project or an area folder, the same ones notes use. Boards follow a folder that is merged or turned into a project
  (and come back with Undo); deleting a project or area keeps its boards, unfiled, and says so.
- **Six new templates** (Eisenhower, 5 whys, fishbone, lean canvas, pros and cons, user journey), each with a preview, and **Save as
  template** for a board of your own.
- Needs `ppos migrate up` (0048; a backup is taken first).

### Added: export everything, and printing

- **Settings → Backup & Data → Export everything** makes one zip you can read without the app: notes as Markdown in their folders
  with their pictures, every board as PNG, SVG and PDF (slide notes and comments as text), tasks, projects, weeks, days, meetings,
  sprints, people, goals, reviews, habits, checklists, skills and career expectations as CSV for Excel, scratch pads, the prompt
  book, your files, and an `index.html` that lists it all. Passwords are never in it.
- It is a copy to read, not a full copy to restore from (that is the backup); the index and Settings name what is not in it.
  Links, task dependencies, goal and skill ties, meeting notes and series, skill ratings and sprint changes are tables too.
- One export at a time, up to 1 GB of pictures, files and texts and 100,000 notes; beyond that it says so.
- Locked notes and boards are left out and listed by title. **Include locked notes and boards** needs the lock open and one more
  yes: the zip is readable by anyone.
- A note, a week, a weekly review and a review have **Print**; "Save as PDF" in the print dialog makes the file. A note prints in
  the light colours also from a dark theme.

### Fixed: the vault's notice about an old recovery code

- Setting up the way back in again takes away the notice that the code before it no longer works.

### Improved: small things on the screen

- **Roadmap**: a name gets the whole width; the Add button lies over its end only while you point at the row.
- **Day timeline**: what happens at the same time lies side by side instead of on top of each other.
- **Layout editor**: X hides and + brings back; the eye now only shows whether something is visible. The note "too narrow to move or
  resize" no longer appears when there is room.

### Fixed: cards made from stickies that lie close together

- **Turn into…** no longer lets a card grow over the sticky beside or below it; where there is no room it keeps the sticky's size.

### Fixed: Undo that failed, and the weekly tidy

- An **Undo** that could not reach the app says so and offers **Try again**; before, its message was gone. When the app refuses it
  (changed since), it only says why.
- **Undo of "Completed"** puts a task back where it was: its place in the list, and no day it did not have.
- **Tidy the Inbox**: closing it offers Undo once more, and the keys go on working after a save that failed.

### Fixed: small things in notes that are prepared again

- One new talking point beside a table or a code block is added alone, not with the whole table or code again.
- **Plan my week** says which objectives were left out because a week holds three, and says so when none fitted.
- "Save a version" keeps the app's label ("prepared") on the text the app wrote.

### Added: words in pictures are found by search

Needs migration (`ppos migrate up`) and Tesseract on the computer (not installed by the app; nothing is downloaded).

- **Settings → Notes → Words in pictures**, off at first: pictures of notes and boards are read in the background, one at
  a time. **Read the words in this picture** does one by hand. Search shows them under **In pictures**.
- Read on this computer only. Pictures of locked notes and boards are never read; locking removes what was read, also
  from the database file. Switching the setting off removes it too. Backups made while it is on hold the words,
  also of pictures locked later.
- A very large picture is read scaled down, one asked for by hand goes before the others, and a restore does not wait
  for a reading: it stops it.

### Fixed: reading a scan leaves no copy behind

- An app killed while it read a scanned PDF left the pages, unencrypted, in `ppos-ocr-…` folders in the system's
  temporary folder. The pages now lie in a private folder in the data folder's cache, which is cleared at the next
  start, and old `ppos-ocr-…` folders of yours are removed once they are an hour old.

### Added: a small window for the Scratchpad or one note

- **Write beside other programs.** The Scratchpad or one note in a small window: from the Scratchpad, a note's buttons, Ctrl+K, or
  Alt+Shift+W (again closes it). Text, tabs or title, Copy all, Turn into, Back to the app. Its size is remembered.
- **On top of other programs** in Chrome, Chromium and Firefox 151 or newer, as far as your desktop allows it. Older browsers get an
  ordinary pop-up that other windows can cover, and it says so.
- It is part of the app's page: it closes when the app's tab is closed or reloaded, and what you typed is kept. While a note is in it,
  the note is not edited in the app as well. A locked note shows only while the lock is open. Opening a share view closes it.
- A note with an open conflict is not opened in it: the app's question is answered first. Text typed just as a lock closes is saved
  when the lock is opened again, wherever that happens; closing the app before that asks first.

### Fixed: text from a crashed tab comes back without opening the note again

- A note opened within a few seconds after the browser page crashed left the typed text until the next opening. It now looks again
  after a few seconds and puts it back.

### Added: marks on lines

- **Important, question, decision, follow up** on any line beside the checkbox: bullets, numbers, checkboxes, quotes and plain
  lines, on several selected lines at once. Set and removed with Alt+Shift+I, Q, D and U, from the / menu or the line's menu; undo works.
- A line shows a small sign with its word for screen readers. In the Markdown it is `{important}`, `{question}`, `{decision}`
  or `{follow up}` at the start of the line, readable in any editor and kept by export and import.
- **Marks** in Notes lists them all, filtered by mark, person, meeting and date. A click goes to the line. Questions and follow
  ups can be ticked done. Locked notes are never listed.
- A callout's title takes no mark. Marks are also read inside a centred, coloured or bold line, and notes written before this
  version are listed from the first start. "Done" in the list has Undo. Search results leave the word out.
- A note locked somewhere else (another browser, the API) loses its words from an open page within a few seconds.

### Added: a page for a meeting

- **Write a note** on a meeting (Today, Meetings & time) makes one real note: "<meeting>, <date>", with what was in the meeting's
  small box first, then Notes, Decisions and Open points, or the template you choose for the series. After that it opens the same
  note. A deleted one asks: restore it, or make a new one.
- **Open from last time** above the text shows what earlier meetings of the series, or earlier 1:1s with that person, left open.
  Ticking there ticks the line where it stands.
- A meeting with a note has a sign in Today and Week. **Prepare 1:1** adds to the note of the next 1:1 when it has one.
- A meeting with a note is kept when its series ends or changes, or the calendar file drops it. A kept one says why. A series or
  meeting moved in the calendar takes its note along when there is one clear successor, else **Use that note** is offered.
- **Prepare 1:1** takes the next 1:1 still to come and makes its note when it has none. When it adds to a note it says so, with **Undo**.
- The small notes box of a meeting is not locked with its note: the locked note says so and can move the text in. Earlier texts of
  the box go into the note's encrypted history, and the meeting's own history no longer quotes them; locking the note does the same
  for them. "Edit meeting" refuses to save the box over a text written meanwhile.
- Going back to schema 0044 and up again keeps the notes but forgets which meeting each belongs to.
- Schema 0046: back up, then `ppos migrate up`.

### Added: screenshots and pictures in notes

- **Ctrl+V with a picture on the clipboard**, outside a text field (also in quick capture), shows it and asks where it goes: a new note,
  today's journal, the note opened last, or the open board, with an optional line of text. Enter takes the choice used last; Escape drops
  the picture (a typed line only with **Discard**). Nothing is sent before that. On an open board a paste goes straight onto the board, as before.
- **Paste a screenshot** and **Picture from a file** in Ctrl+K and in a note's "/" menu.
- **A selected picture in a note** has a corner handle for its width, left/centre/right, a caption, a large view with zoom (double click),
  copy, save as file, replace and delete; all can be undone. A file's bare name does not show as a caption. The width is written as `![caption|400](…)`, which Obsidian reads too.
  Enter on a selected picture starts a new line and keeps the picture.
- While a picture is stored, a placeholder marks its place and typing goes on; a failed one stays with **Try again**.
- A picture for a locked note is stored encrypted from the first moment.
- Pictures of a note you left before they were stored are added together, in order. If the note was deleted meanwhile
  you choose: a new note, or drop them. Words copied with their picture (Word, Excel) paste as words; the picture is offered.

### Added: update from Settings

- **Settings → About → Updates** (also **Check for updates** in Ctrl+K): the version running, a button that looks for a newer one
  (only when pressed; nothing is checked in the background), what is new, and **Update now**.
- Update now saves your open text (and does not start if something cannot be saved), backs up, downloads, and builds the new
  version in a folder of its own while the one you use keeps running. Only then it restarts on the same port and data folder; the page
  reloads itself. If a step fails, or the new one does not start and your data was not changed, you are back on the version you had;
  where that is not certain to be harmless, nothing is moved and the page says what to do. Changed files, or a file of yours where the
  new version brings one, stop it by name; nothing is stashed, reset or thrown away. So does a disk without room. After an update the
  app runs in the background: stop it with `ppos stop`.
- **Updating runs the code from the address your copy came from, with your rights: whoever can push there decides what runs.** Only
  `main` of `origin` is followed, the folder's git hooks are not run, and a changed address is asked about once.
- An update that was cut off is finished from the same place ("Finish the update"). It runs with the lock closed too.
- `ppos refresh` and `ppos update` take new versions the same way: only `main` of `origin` (on another branch they say so and
  change nothing), and they stop, naming the file, when git would replace a file of yours that it ignores.
- Other open windows show "Personal OS was updated: reload". Until reloaded they cannot save; the button saves first. A share view
  says only "Reload to go on".
- Only in a browser on the computer that runs the app, on macOS and Linux, from a git copy on `main`. The first time, get this
  version the old way (`ppos refresh`).

### Fixed: drawings on a locked board could be read from the database file

- **Privacy:** the lock encrypted the words of a board, but not the points of drawn strokes, so handwriting on it stayed readable in the
  file. The points and the pen's pressure are encrypted now too. For boards you locked earlier this is done once, by itself, at the next
  unlock; nothing on the board changes. **Backups made before that unlock still hold them**; the app deletes none.
- The place, size, colour and pen of a stroke stay readable, as for every item on a locked board. How many points it has is told only in
  steps (up to 64, 128, 256 …); a stroke encrypted before this step came keeps its length until it is changed or the board is locked again.
- An older version of the app does not open a locked board with drawings and says "a drawing is a list of x,y points". Nothing is lost:
  update the app, and the board opens.
- What you copied on a locked board can no longer be pasted once the lock closes, on other boards too. A stroke that is being drawn when
  the lock closes is dropped.

### Fixed: a board could show as locked right after unlocking

- An answer about the lock that was asked for before the unlock, but came after it, set the board back to "Locked board". Now only an
  answer asked for after the last change counts, everywhere the app looks at the lock. Text was not lost; a lock that really closes
  still clears the screen as before.

### Added: pens, a marker and an eraser on boards

- Under the pen tool: thin, medium and thick pens, a see-through marker (words under it stay readable) and an eraser that takes whole
  strokes, one Undo for one pass. The last pen, its width and colours are remembered. Lines are smoothed; a real pen's pressure changes
  the width a little.
- Shift draws a straight line; holding still at the end of a nearly straight stroke straightens it.
- **While presenting,** D draws over the slide. It is not part of the board: "Keep on board" puts it there, else it is gone after the show.
- Drawings made before look as they did.

### Notes: find and replace

- Ctrl+F in an open note opens a slim bar: the count ("3 of 12"), Enter and Shift+Enter for the next and previous hit, match case,
  whole words. Ctrl+H adds replace (on a Mac: Cmd+Option+F). "Replace all" is one Undo step and says how many it replaced.
- It opens folded parts to show a hit and finds words across bold or coloured parts. Blocks kept as written are searched but not
  changed, and you are told how many were left. In the split view it works in the pane you are in.
- Replaced words take the look (bold, colour, link) of the first letter of what was found.
- A letter with an accent is found however it is stored (one sign or two) and is never cut in half.

### Notes: tables you can work with

- At the table under the pointer or with the cursor: a grip for the column and for the row (insert, move, duplicate, delete, align,
  sort, header row, delete the table) and a "+" at the right and lower edge. From the keyboard: Alt+Shift+T, or Ctrl+K.
- One copied cell pasted over several selected cells fills them all. Raised and lowered digits keep their look (x², H₂O). Where
  "1.500" could be read two ways, sorting follows the browser's number format.
- Enter goes to the cell below, Shift+Enter breaks the line inside a cell, Tab past the end adds a row.
- Cells pasted from Excel, LibreOffice or a web page become a table, or fill the table from the cursor on. Copied cells paste into a
  spreadsheet as cells. Merged cells and lists in a cell become plain ones, and you are told.
- A table is as wide as its text and a wide one scrolls inside the note. It is stored as an ordinary Markdown table.
- A list, heading, code block or divider can no longer be made inside a cell: it could not be saved.

### Added: a line for a note without opening it

- In quick capture (`C`) or Ctrl+K, `log: rang the bank` puts a line with the time under **Log** in today's journal, and
  `>Note title #Heading: text` puts a line in any note. Before Enter the preview says which note, which heading, and first
  or last; a note or heading that is not there is offered, not made. **Undo** takes exactly that line out again.
- Several lines can be typed one after the other. A line that could not be written stays in the box or in a message, and
  one sent again from there after a lost answer is not written twice. The same words typed anew are a new line.

### Fixed: "Overwrite with mine" lost the other side's text

- When a note or page had been changed elsewhere and you chose **Overwrite with mine**, the text it replaced was gone. It is
  now kept in History first.

### Added: more shapes and an icon search on boards

- Database, cloud, person, document, hexagon, parallelogram, triangle and callout: choose one under the Shape tool, or change a selected
  shape with "More shapes". Arrows end on their outline and the words stay inside.
- **Icons**, offline, found by everyday English words, the last used first: on their own (Insert → Icon) or small inside a shape; colour
  and size like other items. The icon set is loaded only when you open the search or show a board that has icons.
- A diagram made from words gives a box that says "database" or "cloud" that shape.
- They are in PNG, SVG, PDF, copy as picture and PowerPoint (native shapes; a person is two shapes, an icon a small picture).

### Fixed: typing while a text is changed in another window

- **Accents and input methods:** a change from elsewhere no longer replaces the text while a letter is still being composed (´ then e,
  or a Chinese or Japanese input method). It waits, and you get the usual "changed somewhere else" choice.
- **The cursor stays with its words** when a note, a prompt page or a saved field takes over newer text, so the next letters do not
  land in the middle of other words.
- **Smart drawing** no longer withholds its suggestion because a checkbox had the focus, and offers it after you leave a text field.

### Added: earlier versions of a board

- **More → Earlier versions** (also in Ctrl+K) lists how a board was, with the time and what changed in words. Pick one to look at it on the
  canvas; nothing can be changed there. **Bring back** makes the board like it again, as one step you can undo, and other windows follow.
  **Open as a new board** leaves this one alone.
- One is kept by itself before the first change after half an hour or more, after two hours of work without a pause, and before a large
  deletion, tidying, a drawing from words, a mind map from a note and bringing back a version; an imported board is kept as it came in.
  You can keep the board as it is now under a name, and name a version afterwards.
- Nothing is removed by itself. **Settings → Backup & Data** says how much they hold and removes old ones without a name when you ask.
- On a locked board they are encrypted with it, names and those from before the lock too. Pictures that only a version has are kept.
  Backups and `ppos export` have them; a board deleted for good takes them along.
- Back up, then `ppos migrate up`. No board is changed.

### Added: a full disk is said in plain words

- **When the disk is full,** `ppos serve`, `ppos doctor` and one banner in the page say which folder's disk it is, that what was saved is
  still there, and what helps, with the biggest things of the app's own and their size. Nothing is deleted. What you type stays kept in this browser
  as when the app is stopped, and it all goes on by itself once there is room.
- **A quiet word before that,** when little space is left. It can be put off until tomorrow.

### Fixed: a title typed earlier no longer replaces a newer one, and old titles of locked things are hidden

- A title, type, tags or rating of a note or Prompt Book page that this browser still held was written at the next opening, also over a
  newer one. The app now asks which one stays; what was typed is kept until you answer.
- A save that arrives late, after a later one of the same field, changes nothing. A save key counts for one text in one field of one item.
- A task title, project or board name with a line break is no longer taken for "changed elsewhere".
- **Privacy:** the first title of a note is often its first line, and the history kept it readable after you renamed and locked the note.
  Locking a note or board now removes every title but the present one from its history; a note's versions keep theirs, encrypted. For what
  you locked earlier this is done by itself: the history at the next start, the versions at the next unlock. Backups from before that
  unlock still hold the old titles of versions, one named `pre-clean-up` too.
- **Privacy:** the server's log no longer shows what was searched for: it says the address without what comes after the `?`.

### Fixed: changing the days of a series threw away what you had written on coming meetings

- A coming meeting with text in its notes box, a rating or a status now stays on its old day when the series moves, and the
  message says how many stayed. Meetings already removed this way are not brought back.

### Added: Share view

- Show one board and nothing else: **More → Share view** on a board, Ctrl+K, or **Alt+Shift+V**. It opens its own window with the
  drawing tools, Draw with words and presenting; no sidebar, search, capture, lists or names from the rest of the app. Task and
  note cards on the board can be blurred. F is full screen.
- It protects against looking, not against someone at the computer. In a video call share that window, not the whole screen.

### Added: shortcuts for layouts

- Every layout can have a shortcut; the first nine have **Alt+Shift+1** to **9**. Change or remove it in Settings → Layouts; a
  combination that the app, the browser, the desktop or another layout uses is said at once. They work while typing, and nothing
  typed is lost. Ctrl+K and the shortcut help show them.
- A layout can open a page when you choose it (for example Boards).

### Fixed: after unlocking a board, the page could show the text from before your last change

- The change was saved, but the screen showed the older text. A read of the board that a save overtakes is now read again.

### Added: open points

- **Notes → Open points** (also in Ctrl+K) lists every unticked checklist line of your notes, by note, person or project, with a filter.
  A person's page shows theirs. Notes not saved for 90 days are folded away, never dropped.
- A tick there changes that one box in the note, as your own save with a version. Nothing is written when the note has changed since
  the list was read, or has text that is not saved yet. **Make a task** works there too; a tied line's tick completes the task.
- Locked and archived notes and templates are not listed. Search no longer shows the characters of task links.
- **Make a task** from the list has an **Undo**: the line is as it was and the task is gone. A line whose task was deleted is tied
  to a new one in place of the old link, and says so.
- A line opens at its place in the note. A locked note's first words leave the list of notes in every window at once.
- A very long paragraph of task links is saved quickly.
- Schema 0044: back up, then `ppos migrate up`; the lines of your existing notes are read at the next start, and no note is changed.

### Fixed: a smart drawing suggestion that sometimes did not come

- After a move that was let go very quickly, mostly on a busy or slow computer, nothing was suggested. It now comes every time.

### Fixed: the first letters typed after a click could land at the start of the note

- Click into a note that did not have the cursor, at the place where the cursor last was (often the end, after the note was changed
  in another window), and type at once: the first letters went to the **start** of the note. They now go where you clicked. Nothing
  was removed: if you miss the first letters of a word, look at the top of the note or in its History.

### Fixed: the password box stays away while a locked board is only looked at

- Moving or zooming a board at the moment its lock closes no longer opens the password box by itself.

### Fixed: the full export with a lock set up

- **The JSON export of everything** failed as soon as a password for locked notes and boards was set. Locked things are in it
  encrypted, with the lock's keys (encrypted too, as in a backup).

### Added: a lock also encrypts the pictures

- **Locking a note or board encrypts its pictures too,** those of older versions and the trash included. With the lock open they show as
  before; the browser does not keep them. File names no longer tell which picture it is.
- **A picture that something unlocked uses as well stays readable.** The message after locking says how many. It is encrypted once the last
  unlocked use is gone. Removing the lock puts the pictures back.
- **What you locked before** is done once, in the background after the next unlock, with a normal backup first (`...-pre-lock-pictures`).
  **That backup and older ones still hold the open pictures;** delete them yourself if that matters to you.
- An older version of the app shows a locked picture as missing. Nothing is lost.

### Fixed: a board that locks no longer asks for the password by itself because you had just moved the view

### Changed: a calmer bar above a board

- The bar keeps Find, **Present** (its arrow opens the slide list), Draw, Ideas, Comments (with a number only when there
  are some), the lock, Export and **More**. Labels give way before anything is moved.
- **Image, Card, Insert kanban and Mind map of a note** are under **Insert** in the tool bar on the left. **Vote, Link for
  a note and Delete board** are under More.
- All of them are also found by name in Ctrl+K on an open board. The menus work with the arrow keys and Esc.

### Added: a note as a mind map, and new tasks under an epic or story

- **Make a mind map** from a note (the fork button above it) or on a board (**Mind map of a note**). Headings and nested
  lists become branches. You see them first; the note is not changed, and later changes do not follow.
- A long point is shortened on its sticky, which links to the note. Over 150 branches, the headings are offered instead.
  A locked note going onto an open board asks first.
- **Turn into…** tasks or a project can file the tasks under an epic or story that exists (searched for, shown with its
  path) or a new one. One Undo takes all of it back.

### Added: narrower searches

- **tag:, person: and in:** in Ctrl+K and the notes filter, together with "exact words" and -word. `in:` takes notes, tasks, boards, documents, prompts, inbox, library, archive, or a project or folder name. Known tags, people and places are suggested while you type. Anything else with a colon is plain text.
- **Spelled a little differently:** when a search finds little, close words are tried and their results are listed apart as "Similar". Never for quoted words.
- **No kind is crowded out:** when a word matches very many items, a search still shows the best few tasks, notes, boards, prompts and document passages that would not have made the list.
- **Nothing left out silently:** the search says when there are more matches than shown, when documents are still being read or have no text, and that locked notes and boards are not searched by their contents.

### Changed: a busy local model is found again by itself

### Added: a board as PowerPoint

- **Export → PowerPoint (.pptx):** one 16:9 slide per frame, in the order of the slide list, skipped ones left out; a board without
  frames on one slide. Words, boxes, stickies and tables stay real and editable; straight and right-angle arrows stay tied to their
  shapes; curved ones are editable lines. Speaker notes only with *PowerPoint with speaker notes*. A locked board asks first.
  The file is made on your computer; nothing is sent anywhere. New dependency: `python-pptx` (run `commands/refresh.sh`).

### Added: zoom into one item while presenting

- **Double-click** an item, or point at it and press **Z**: the view glides to it. Again, **Esc** or a click goes back (no
  movement with reduced motion). The first press of → while zoomed only goes back.

### Fixed: the app's shortcuts stay out of a presentation

- While a board is presented, **G then a letter**, **C**, **?** and **/** no longer act on the app behind the slides.

### Added: speaker notes and a presenter window

- Write **notes** for a slide in the slide list (up to 4,000 characters; encrypted on a locked board like other text).
- While presenting, **S** (or the button in the bar) opens a **presenter window**: this slide, what the next press brings, your
  notes, the clock and the time so far. Keys and Back / Next work in both windows; **F** brings full screen back.
- Notes are never on the slides, in search, in the local model's reading or in exports, except *PDF with speaker notes*
  (not offered on a locked board). A frame copied from a locked board to another board comes without them.
- **Going back to an older version:** it cannot open a board with long speaker notes, and it does not know that they are
  private.
- While a locked board is presented, your keys, clicks and mouse movements count as use, so the lock does not close in the
  middle of a talk. A minute before it would, the presenter window says so (**Keep open**). Without you it locks as before.

### Added: all slides while presenting

- **G** (or the grid button in the bar) shows every slide; a click goes there, and a skipped one can be opened from here.
  Type a **slide number and Enter** to jump.

### Added: the slide list of a board

- The button beside *Present* (or **Shift+F**) lists the frames as slides with small pictures. **Drag** one to set the order (or
  Alt with ↑ ↓), **skip** one, or **rename** it (the name is the frame's title). The show and the PDF use that order; a board
  where nobody set one is in reading order, as before.

### Fixed: a busy local model is not called off

- When the local model answers the first short check too late (busy, or still loading), the app asks again every 5 seconds. Before,
  "not reachable" could stay for a minute, or until the page was opened again.

### Added: commands with blanks

- Write `ssh {{user}}@{{host}} -p {{port=22}}` or `deploy {{env:dev|prod}}` in a code block: **Fill in** beside Copy asks for the values,
  shows the text as it will be copied, and copies it with Enter. Nothing is run, and nothing is escaped.
- In the **Scratchpad**: *Fill in* for the selection, or for the paragraph at the cursor. The pad stays as typed.
- **Ctrl+K → Commands** finds such blocks, the code blocks of starred notes, and Prompt Book pages with blanks or a rating.
- The last values are remembered on this computer, never for names that sound secret (they are hidden) and never for locked notes.
- The Prompt Book's variables now understand the same defaults and choices.

### Fixed: the last words typed before a page is closed

- **A newer text of another window is never overwritten** when you close the page right after typing in a field (a task, day, week, sprint,
  project, board or document title, a meeting topic, a skill category, a person's role). The save says what it was typed over; what is
  refused is kept in this browser, and at the next start you are asked, or both texts are kept.
- **Every such field** is now sent with a request that outlives its page; before, only task fields and reviews were. A text over 64 KB is
  saved at the next start.
- **Quick add is one step:** the task with the day and project of its list, or nothing. "Try again" never makes a second one, also when only
  the answer was lost, after a reload or a restart; also for notes and meetings. What it made and you deleted since is not made again by
  itself. A line whose page was closed before the answer came is back in its row at the next start.
- **A text that had arrived never comes back** over what another device wrote after it.
- **A role is asked about,** not written together with the other one into its one line. A role, talking points and reviews that could not
  be saved go on being sent when you leave their page.
- **When the browser's storage is full or off,** the message says that no copy is kept, and closing the page asks first.
- Pages still open from before the update save as before, without these checks: reload them once.

### Added: daily helps on boards

- **Copy as picture:** the selection, or one frame, to the clipboard as a PNG (2x), drawn like the export: *Ctrl+Shift+C*, the new
  right-click menu, or *More actions* (for touch). White or the slide's background. A locked board asks first, and so do the PNG, SVG and PDF exports now. Where the browser
  refuses the clipboard, the file is offered instead.
- **Copy and paste the look** (*Ctrl+Alt+C*, *Ctrl+Alt+V*, or the menu): fill, line, font, text size and alignment, also between
  kinds (what both have). Never words, the item's size, links, votes, pins or groups. One Undo.
- **Change type** in the menu: sticky, rectangle, ellipse, diamond, text. It stays the same item (words with their format, arrows,
  group, comments, votes) and grows taller when the words need it. One Undo.
- **Make room:** hold *M* and drag on empty canvas (also inside a frame). Everything right of the line, or below it, moves along;
  a frame the line cuts grows; pinned items stay. A line shows where. One Undo; Esc cancels.
- **Black screen while presenting:** *B*; any key or a click brings the slide back as it was.

### Added: a pointer while presenting

- **P** (press for on and off, or hold it), or the button in the bar: a bright dot with a short trail follows the mouse or finger.
  Hold the button and drag to **draw a line that fades** after about two seconds; nothing of it is saved.
- The bar and the mouse arrow **go away** after three seconds without movement.

### Added: step by step while presenting a board

- A frame can show its items **one by one**: select it, *Steps* → *Show one by one*. An order is proposed (reading order, along the
  arrows; an arrow comes with the item it leads to, a group as one, pinned items are there from the start). Click items in the order
  you want, *Together with the one before*, *Always there*, earlier or later; each change is one undo step.
- While presenting: → / Space / click (or a swipe) shows the next step, then the next slide; ← goes one back; Shift with → or ← a whole
  slide; Home and End. The bar shows slide and step. What has not come yet is not in the page at all; exports show every slide complete.
  The dots of the canvas are no longer shown on a slide, and in the dark a frame on screen is a quiet surface instead of mid-grey.
  A drawing placed by *Draw* is shown box by box, along its arrows; pictures of later steps are loaded when their slide opens.

### Added: say what to draw (Smart drawing, step 3; your local model)

- In the Draw panel: **Say what to draw** ("a support ticket from report to fix", "add a check before shipping"). The model writes only the
  text; you see it with its preview, change what you like, then *Place* or *Update*. **Suggest improvements** offers up to three versions.
- Only your wish and this drawing's text are sent to the model, never anything else of the board, and never anything of a locked board.
  An answer that cannot be read is asked for once more, then refused; your text stays. *Stop* drops an answer on its way.
- Without a local model the line is not shown.
- A long flow (16 boxes or more, over twice as high as wide) goes on in further columns, so that it can be read on a screen.
  Editing never moves what is there.

### Added: smart drawing on boards (step 1)

- A switch **Smart drawing**, beside *Snap* and in Settings, Boards. It is **off at first**; off, nothing is suggested, offered or fitted.
- **Fitted arrows:** the sides that face each other, a straight line when the items are in line, else an elbow; around other items
  where there is a simple way; several arrows on one side spread evenly, a tree's branches from one trunk; labels stand clear. They
  follow their items, and look the same in exports, slides and notes. New arrows are fitted while the switch is on; *Fit arrows* does
  it for the selection. An arrow whose route you picked stays as you made it.
- **Quiet suggestions** after you move, add or resize: line up, space evenly, make the same size. One small chip with a preview;
  *Apply* does it (Tab too, where Tab would do nothing else; one Undo takes it back), *No* or Esc drops it for good. Three in a row turned down: quiet until the board
  is opened again. Pinned items never move; groups move as a whole.
- **Tidy drawing** for the selection: sizes, rows, columns, gaps and arrows at once, shown first.

### Added: words to a diagram on boards (Smart drawing, step 2; no model needed)

- **Draw** (top bar and ⌘K while *Smart drawing* is on): write `Order -> Check? -> Ship`, `Check? -> Tell customer: no`, an indented list
  for a tree, or a plain Mermaid flowchart. The preview grows on the board as you type; **Place** adds ordinary shapes and arrows as one
  group and one undo step, in a free place of the view. A line that is not understood is marked and named; the rest still draws.
  At most 60 boxes.
- **Edit drawing** (toolbar of a selected drawing): change the text. Boxes are matched by name; what you moved stays, words you wrote in a
  box stay, new boxes stand beside their neighbour, removed ones are marked red before you press *Update*.
- On a locked board the drawing's text is encrypted with the board's other text. It goes with a copy only when the whole drawing is
  copied on the same board; a copy of single boxes carries their own words only. A copy is a drawing of its own.
- The text offered for editing follows the board: a box deleted by hand does not come back. A renamed step keeps its box. When the
  drawing changes while its text is open (another window), the panel says so; *Take in their changes* adds them to your text.
  Your text is never changed unasked, and what you were not shown is never removed.

### Added: a task tied to its line in a note

- **Make a task** on a checklist line (selected text, the `/` menu or the block menu) makes the task and ties it to that line with a small
  chip. A plain line stays as it is, unless you choose **Make a task and keep it here**. The Undo in the message takes back both.
- The box of a tied line is the task: tick it in the note, in Today, Week or the board, and the other follows. The chip shows the planned day and opens the task.
- The task says **From note**, with the line and the way back to it.
- In the note's text the tie is a plain link, `[task](#/task/…)`. The app never writes to a note for it: the `[x]` is brought up to date
  when you next save the note yourself, and in exports.

### Fixed: the old text of a locked note or board could still be read in the database file

- **After locking,** pieces of the old text stayed in unused parts of `ppos.sqlite3`, in the search index and sometimes in its log. Now they
  are overwritten, also when you delete something for good or empty a trash.
- **What you locked before** is cleaned once, by itself, in the background after the next start, with a normal backup first
  (`...-pre-clean-up`). That backup does not hold the old text either; delete it like any other when you no longer need it.
- A `ppos` command that meets the database while it is being cleaned says so, instead of "database is locked".
- New backups hold none of it. **Backups made before you locked something still hold its text;** none is deleted. Delete them yourself if
  that matters to you.

### Added: small daily helps in notes

- **Copy a code block:** a button in its corner on hover or keyboard focus, always there on touch, also in embedded and read-only
- **Insert a template here:** "Template" in the `/` menu puts one in at the cursor, with {{date}}, {{time}}, {{weekday}} and {{title}} filled in. One Undo takes it out; nothing is replaced.
- **Scratchpad into a note:** "Add to an existing note" puts the pad's text (or the selected part) at the end of the note you pick. The pad stays as it is, and the message offers Undo.
- **Decision callout:** "Decision" in the `/` menu (`> [!decision]`), with a calm teal look in light and dark. In the file and in exports it is plain Markdown.
- **Scratchpad menus stay on screen:** on a narrow window "Make…" no longer runs off the right edge.
- **Templates and added text behave better:** no "Template" inside a table; {{…}} inside code stays as written; indented text added after a list no longer becomes part of it.
  notes. It copies exactly the block's text.
- **Search** (Ctrl+K, documents and the notes filter): `"exact words"` must stand together, `-word` (or `-"two words"`) leaves out
  what has it. Plain words work as before. Word endings are still ignored (*reviews* finds *review*).

### Added: one command for everything

- **`commands/refresh.sh`** (or `ppos refresh`) repairs the `ppos` shell command, gets the latest version, stops the running app, builds
  and starts it again, on port 9876 or the one you chose. Another program on the port is left alone. `install-shell.sh --port N` keeps the port.

### Fixed: search in Knowledge while a document is being read

- A search made before a new document was ready kept saying "No passages match". It now looks again when the document is ready, and says when
  it is still searching, when a document is still being read, and when the search failed.

### Fixed: a prepared 1:1 note could lose your own text

- **Prepare a 1:1** again on the same day, and the evidence pack written again, only **add what is new**. Every line you typed, ticked
  or moved stays where it is, also when a heading was formatted, renamed, deleted or is there twice. A line you took out does not come back.
- When nothing is new, nothing is saved. The text before is always in History.
- "Plan my week" no longer replaces weekly objectives you typed after the plan was made.

### Changed: reading scanned PDFs keeps the computer free

- **OCR** uses one processor thread per page. On a busy computer three scanned pages took 16 seconds of processor time instead of 210,
  with the same tools. Set `OMP_THREAD_LIMIT` yourself to use more.

### Fixed: one pad became two when the page was closed during a save

- **Scratchpad:** when a page was closed while the first part of a text was being saved, the next page showed two pads: the first part,
  and the whole text as "(other window)". No text was lost. Now the pad goes on as one, with all of the text.

### Added: formatted text on boards (B-058)

- Stickies, shapes and text items can have **bold, italic, underlined and struck out** words, bulleted and numbered lists, boxes to tick
  and links; and as a whole a **font** (sans, serif, mono, handwriting), a **size** (S to XL), a **text colour** and a place (left,
  centre, right; top, middle, bottom). Only fonts of the app or of your system are used, nothing is loaded.
- **Aa** in the toolbar opens all of it. While you edit, a small bar has the buttons for the selected words, and the text looks as it will:
  the marks show, dimmed, only around the words the caret is in. Keys: **Ctrl/Cmd+B, I, U, K** (link), **Shift+S**, **Shift+7, 8, 9** (numbers,
  bullets, boxes); Enter goes on with a list, Tab and Shift+Tab move a point in and out; Alt+F10 goes to the buttons.
- The text itself stays plain and readable (`**bold**`, `- a point`, `1. a step`, `- [ ] to do`), and opening a board changes nothing in it;
  text on older boards that is written this way is now shown formatted. A tick changes one character and can be undone.
- **Links** open on a click in a new tab, only `http`, `https` and `mailto`; dragging by a link moves the item. Double-click beside a
  link, or Enter, edits the text.
- Exports and note pictures show the same. A note made from a board keeps the format; tasks, labels and titles
  get the plain words (a link keeps its address).
- On a phone the zoom bar stands above the board tools and no longer covers them.
- Fixed: text you typed into an item that was deleted elsewhere was sometimes not offered again after a locked board was unlocked with
  the button on its page. It was still kept, but Restore and Discard did not show.

### Added: full formatting in notes (B-102)

- **One toolbar above the note** with everything: headings, font, text size, bold, italic, underline, strikethrough, text colour,
  highlight, alignment (left, centre, right, justified), lists, quote, code and **Clear formatting**. On a phone it scrolls sideways.
- **The toolbar on selected text** has underline and strikethrough too, and **Aa** for font, size, colour and alignment. The / menu
  knows them as well: type `/centre`, `/red` or `/large`.
- **Keys:** Ctrl/Cmd+U underline, Ctrl/Cmd+Shift+X strikethrough, Ctrl/Cmd+Shift+L left, Ctrl/Cmd+Shift+E centre, Ctrl/Cmd+`\` clears.
- **Your notes stay Markdown files.** What Markdown has no sign for is written with a few fixed HTML tags that Obsidian shows as well;
  a note without such formatting is written exactly as before, and any other HTML in a note stays as it was. In a table the whole
  column is aligned, because that is what Markdown can hold.
- Text pasted from Word or the web keeps only formatting from this list. Search, previews and the AI see the words, not the tags.
- An embedded note (`![[…]]`) shows this formatting too. The name of a callout cannot be aligned; the app says so.

### Fixed: bold text that starts or ends at a sign inside a word

- Bold, italic or struck text that began or ended at a sign such as `&`, `<`, `_`, `[` or `!` right beside a letter could be stored with
  extra or wrong characters (`a&lt;b`, stray `**`). Every character is kept now: the sign itself is no longer bold there, because
  Markdown cannot say so. A `[[link]]` or `![[embed]]` that is made bold inside a word stays one.
- A `[[link]]` followed directly by `(` stays a link too: it is written `[[Plan]]\(alt)`, no longer `\[[Plan]\](alt)`.
- `__init__` that was pasted or inserted as plain text stays plain text (it came back as an italic *init*).
- A non-breaking space alone, first or last in a table cell is kept.

### Changed: typing in long notes is much faster

- A key costs the paragraph it is typed in, not the whole note: a note of 1,000 formatted lines is written in about 1 ms instead of
  over 100, and 5,000 lines no longer hold up typing.
- `docs/data-and-backups.md` says what changes in a note from another program when you first type in it.

### Added: groups on boards (B-057)

- **Fields keep what you type when a save fails.** Task text, objectives, reviews, sprint goal, name and notes, project name and area, meeting topic, roadmap rename, board and document titles and skill category are kept in this browser and sent again, also after a reload; a newer text from another window is not overwritten without asking. A quick add or bullet point that failed stays in its box.
- **Ctrl/Cmd+G** (or Group in the toolbar) puts the selected items into a group: a click selects all of it, and it is moved, copied and
  deleted as one. **Ctrl/Cmd+click** picks one item of it; double-click still edits. **Ctrl/Cmd+Shift+G** takes it apart.
- On a phone the whole selection toolbar can be reached, and the corners of the selected item are easier to catch with a finger.

### Added: moving and resizing by hand on boards (B-054)

- **Handles on all sides and corners** of the selected item; a side is pulled anywhere along its edge. A corner of a picture keeps the
  proportions (Shift frees them); for other items Shift keeps them.
- **Alt+drag copies:** the copy moves, the original stays. Copies take the arrows between them along, also with Duplicate and paste.
- **Guides:** while an item is moved or resized it snaps to the edges and middles of other items and to equal gaps, and lines show it.
  Hold Ctrl (Cmd) to place it freely; with **Snap** off nothing is pulled, and what is in line is still shown.
- Items that are moved together keep their distances (each one was put on the grid by itself before).

### Added: "Turn into…" and the Ideas helper on boards (B-059, B-060)

- **Turn into…** in the toolbar above a selection makes **tasks, a note, or a project with its tasks** from stickies, text, shapes
  or a whole frame. You see it first and can change the titles, the project, the day and the time (30 minutes unless you chose another
  estimate for new tasks), or leave some out. Then a message with **Undo**. It takes the place of the **To task** button.
- What was made has a **small link on the item**: to the note, or to the task whose live card it became.
- From a **locked board** nothing is made before you tick that its words may be copied out.
- **Ideas** in the bar above a board: your local model groups and names stickies, suggests next ideas, and sums up. Take, change or
  leave each one; nothing is saved before. Without a model, or on a locked board, the panel says why, and what works without it.
- What you wrote in a preview or a suggestion waits when you close it, in this page only. Leaving the page asks first.
- `POST …/outcomes/tasks` takes a `day` and `minutes` for each item. No migration.

### Added: arrow styles and quick connect on boards (B-056, B-055)

- **Arrows:** straight, elbow or curved; an arrowhead at the start, the end, both or neither; three widths; dashed; six colours that
  can be seen in the light and the dark theme. Select an arrow for its toolbar. Arrows made before look exactly as they did.
- **Loose ends:** an arrow can begin or end anywhere. Drag the round handle at an end to put it on another item or on the canvas.
  An arrow copied without its items keeps its place with loose ends (before, it was not copied).
- **Quick connect:** point at an item for four dots. Drag a dot to another item to link them, or click it for an empty linked item
  on that side, ready to type. From the keyboard: Ctrl+arrow key. Two selected items have a **Connect** button.
- SVG, PNG and PDF exports and the pictures in notes show the new styles. No migration. An older version of the app cannot open a
  board that has an arrow with a loose end.

### Fixed: two notes side by side, the block keys act on the right note

- With two notes open, the block menu by keyboard (Alt+Shift+M) worked on the other note: Delete could remove a block there, or the
  Notes page failed. Every open note now has its own keys.

### Added: the vault's encrypted copy in a private Git repository (B-077)

- **A repository of its own**, used for nothing else: it holds the encrypted vault file and a short README. Off until you set it up
  (Vault → Vault settings → Sync with Git, or `ppos vault sync setup`). Your own SSH key or saved Git login is used; the app stores none.
- **Saves never wait for it.** They are sent a little later, also after being offline.
- **Test the connection** says in plain words what is wrong with the login and what to do, before anything is sent. A short guide shows how to
  make an empty private repository.
- **Two computers:** "I have a vault on another computer" (or `ppos vault start-from`) takes the vault over on a new one. When both changed, the entries are merged; of a value changed
  twice the newer is shown and the other is kept in the entry. Nothing is ever overwritten there.
- **Stricter while it is on:** the passphrase must be the generated words or as strong, because the other place keeps every version for ever.
  A long passphrase you made up yourself needs a separate yes.
- **An older copy takes nothing away:** neither one put into the repository, nor an older version or backup opened here, deletes entries or
  brings an old passphrase back.
- **A recovery code turned off or renewed on another computer:** the sync sets this computer's recovery file aside next to the previous versions
  and says where it is. It deletes nothing, and an interruption does not lose the message.
- **`ppos vault check-sheet`** tells whether the passphrase on your recovery sheet opens the vault.

### Fixed: Vault, found in the review of the page

- Text typed for an entry that another window deleted stays in the list and can be saved. After a conflict, a field that the other window added stays, and
  each field can be looked at on both sides.
- After sleep a shown value leaves the screen at once. Notes that were only opened for editing are not kept after a lock.
- "Do not clear" keeps the clipboard, for when you copied something else meanwhile; the page says when it was cleared after you were in another program.

### Fixed: the search button in the sidebar was squeezed in low windows

- It keeps its height, and only the list below it scrolls.

### Changed: smooth zoom on boards (B-053)

- **A trackpad pinch (or Ctrl+wheel) zooms by the size of the gesture**, around the pointer, instead of 10% per event. A notch of a
  mouse wheel is still one 10% step, with a short glide; so are the zoom buttons and keys. No glide with reduced motion.
- **Touch screens:** two fingers zoom and pan. A drag that had begun with the first finger is put back, and nothing is added.
- The browser's own page zoom no longer reacts over a board. Scrolling a long text in an open editor no longer moves the board too.
- Boards with many items zoom and pan with much less work: the board is no longer rendered for every step.

### Changed: board code split into modules (B-070)

- `BoardsView.tsx` (about 2,600 lines) is now `components/board/`: hooks for state, view, saving, conflicts, editing, gestures and
  keyboard, and components for what is drawn. No change in behaviour.

### Fixed: the unlock dialog no longer empties the password while you type

- When another save was refused while the dialog was open, it asked again and cleared the field.

### Fixed: unsaved text on a locked board is not lost

- What you type on a locked board is never written to browser storage, so it was lost when the lock closed while you were typing
  or before the save, when you left the board while the server was failing, or when you left a board that had been deleted
  elsewhere. It is now kept by the page until it is saved: unlocking, or opening the board again, brings it back. The sidebar,
  links, Back and "All boards" all behave the same and never ask; closing or reloading the page asks first.
- If changes are still waiting after you left, a message names the board, with **Open board** and **Discard**.
- Locking a board that still has kept text shows the Restore / Discard message again next to the reason.
- "Restore as a new board" stays available when the lock closes more than once.
- Locking a board in one window makes every other window drop its readable copy of unsaved text at once and keep it in the page.
- Messages on locked boards no longer say that edits are "kept in this browser"; one that is up when the board is locked goes.
- **Discard** on "Not saved yet" says what was thrown away (the text only while the lock is open) and has **Undo**. Discarded text is
  not offered again when the board is locked once more. When the lock closes meanwhile the text goes and the Undo stays; closing or
  reloading the page asks first as long as there is an Undo. A closed tab's copy that is newer than what was discarded stays.
- Text that a closed tab left readable in this browser, of a board that was locked later, is announced with **Open board**, which
  saves it. It is never removed unsaved. There is one message per board, also when changes of this page wait too.
- An arrow with a loose end whose place cannot be read no longer keeps the whole board from opening; it is drawn beside its other end.

### Fixed: a finger on a board toolbar and another on an item

- The item was dragged; now nothing moves.

### Fixed: details of reshaping the folders (B-097)

- A folder made a project and then a folder again: undoing the two steps in either order brings the notes back to their folder.
- Undo gives a folder that comes back beside a new one of the same name a number ("Plan 2"); it gets its
  own name back when undoing another step removes the new one.
- A saved view of a folder or project that was deleted says so and lets you choose another place; the view is kept.
- "That folder is gone" instead of a message with its number.

### Changed: underlined headings

- Headings written as text with a line of `===` or `---` under it are in the outline of a note, too.

### Added: move text from one note to another (B-098)

- **Move to note… and Copy to note…** in the menu of a block, for selected blocks and for a folded section. Search the notes
  (recent ones first) or make a new note from the text; it goes to the end or under a heading you choose.
- **Nothing is lost on the way.** Unsaved typing is stored first, then both notes change in one step and each keeps its earlier
  text in History. If one of them was changed meanwhile, nothing happens and the app says so.
- **One Undo puts both back,** unless one was edited since; then nothing changes and the app says so.
- **A lost answer is asked for again,** and the text is moved once. Until it is known what happened, both notes are read-only
  (text, title, tags and kind), also after leaving and coming back, and the app says so.
- Leave a link where the text was, if you like (remembered). Links in other notes to a heading that moved now point to its new
  place; when that is not clear, and for locked notes, the message says how many to check.
- Text of a locked note goes into an open one only after an explicit yes, and a new note made from it is locked too. Nothing goes
  into a locked note while the lock is closed.
  When text of a locked note was moved into an open one and is taken back, the message says that it is still in that note's History.

### Fixed: a dialog opened again right after closing

- Opened again in the moment its fade-out ended, the command menu, or any dialog or side panel, stayed invisible although
  the app thought it was open. Each opening is now a new panel, and the command menu starts empty. The same goes for the
  Scratchpad panel, which also keeps the focus when opened again.

### Added: automatic encrypted copies in a second place (B-084)

- **Settings → Backup & Data → Copies in a second place.** Pick a folder on a USB disk, a network share or in a synced folder and a
  passphrase; from then on one encrypted copy a day is made by itself. Off until you set it up.
- **One file and the passphrase bring everything back,** also on a new computer: notes with pictures, documents, boards, locked
  content, the Scratchpad and settings.
- **The passphrase is not stored.** The computer keeps a key that can only encrypt; the one that decrypts travels in each copy,
  locked by the passphrase. "Do I still know it?" checks a passphrase without a restore.
- **Honest about the last good copy.** A copy counts only after it was read back and compared. A missing or full disk, or a
  share that hangs, never holds up the app; the page says what is wrong, and a note appears at the top when the last good copy is
  older than 7 days (you can change that, or put it off until tomorrow).
- **Nothing in the folder is overwritten.** Every copy is kept, with the space used shown, unless you set a limit; then only this
  app's own oldest copies go, after a newer one was checked.
- **A damaged database is never copied over good backups.** It is checked before each copy and each automatic daily backup. If it
  is damaged, missing or empty, no backup is made, no older one is deleted, and the app says so. A restore works
  even then; the damaged file is kept.
- **A lost database is not replaced by an empty one.** If the file is missing or empty but there are backups, the app does not start; it
  names `ppos restore <file> --force` and how to start empty on purpose. A new folder starts as before.
- **The daily backup is made once,** also when several pages or programs ask at the same moment, and deletes at most one older one. One made
  while the clock was wrong no longer stops the later ones.
- A restore says what to do when the current database cannot be opened. A `ppos restore` is not disturbed by another `ppos` command.
- A `ppos` command in a terminal no longer removes the unfinished files of a copy, backup or restore that the running app is making.
- Restoring an encrypted file in the browser now works with a passphrase that has letters outside English. No migration.

### Security: stronger password hashing (B-079)

- **The lock and encrypted backups now use Argon2id** (128 MiB for the lock, 256 MiB for backups, 3 passes) instead of
  scrypt at 32 MiB. Your password, recovery key and passphrases stay the same. An existing lock is made stronger the
  next time you unlock it (the recovery key's half when you next use the recovery key), in one database step: a crash
  leaves the old key or the new one, never something unreadable.
- **Encrypted backups made before stay readable.** New ones carry their settings in the header. A manipulated file or lock
  gives a clear error and cannot use up the memory; before, an altered header or chunk length could ask for gigabytes.
- Password guesses are checked one at a time, so parallel requests cannot get around the waiting time, and a password change
  made elsewhere at the same moment is never overwritten.
- **There is no way back to an older version of the app with an upgraded lock:** older versions cannot open a lock that was set or
  made stronger by this one, nor an encrypted backup made by it. Needs `cryptography` 44 or newer
  (the lock file already has it). No migration.

### Added: a way back into the password vault (B-101)

- Optional and off by default: a random recovery code, which you send to your own mailbox, and three questions with your own answers.
  Together they replace a forgotten passphrase by a new one; the code or the answers alone open nothing. The app sends no mail itself.
- **Set it up** in Vault → Vault settings → Way back in, or right after making the vault. It opens a message in your own mail program; you can
  also copy or print the code. It says plainly what it cannot do, and whether an answer is too easy while you type it.
- **"Forgot your passphrase?"** on the locked page asks for the code, the answers and a new passphrase, and then gives you a new code. It never says
  which part was wrong. Older versions and backups still open with their old passphrase.
- It counts only after the code and the answers were tried out once, and it stays valid when you change the passphrase. A passphrase changed on another
  computer is noticed: the app says so and changes nothing.
- Renewing and turning off can set a new passphrase in the same step: only that shuts out old copies of the files, for example in backups.
- The waiting time after wrong passphrases or codes survives a restart of the app.
- With the Git sync: a code works on the computer where it was set up, and stays valid when the passphrase is changed on the other one. Turning it off or
  renewing it counts on both, and the sync says when the code of this computer does not count any more.
- The questions can be read without the passphrase, and whoever has your mailbox, your files and the answers can open the vault: section 14 of
  `docs/specs/vault.md`. While it is on, an older version of the app cannot open the vault file. No migration.

### Added: the vault for passwords, keys and private notes (B-076)

- **New page "Vault"** in the sidebar (G Y). Creating it offers six random words as the passphrase first; an own passphrase is a second step, typed twice.
  Nobody can recover a forgotten passphrase, and the page says so before you start.
- **Everything by keyboard:** type or press / to search titles and addresses, arrows to choose, Ctrl+C copies the password without showing it.
  The clipboard is cleared after 30 seconds, and the page says so when the browser did not allow it.
- **Entries** with user name, password or key, address, notes and own fields; a generator for passwords and words; the history of every entry;
  Recently deleted, which never empties itself.
- **Lock now** is always in reach and blanks every window at once; it also locks by itself after 1 to 60 minutes. What you typed and did not save is
  back after unlocking.
- **Settings of the vault:** idle time, a new passphrase, earlier versions of the file, and a recovery sheet to print with a line for writing the passphrase by hand.
- The command menu can start an entry and lock the vault. It never finds an entry.

### Added: core of the password vault (B-076)

- Design in `docs/specs/vault.md`. The core keeps logins, keys and
  notes in one file in the open age format with its own passphrase (names and addresses encrypted too), with atomic saves,
  every previous version kept, revisions for two windows, an idle lock, slowed-down guessing, and a generator for
  passwords and word passphrases.
- The new folder `vault/` in the data folder is part of every backup, always encrypted.
- API `/api/secrets-vault`: only for the app's own page in a paired browser on this computer, with a session for each window that ends
  with every lock. Scripts with the API token, network binds and development settings are refused. The rules are section 7 of the design.
- Reviewed independently and corrected: restoring an app backup keeps the live vault, every save is opened again before it counts,
  a new passphrase needs full strength, easy passphrases and links are refused, suspending locks, no core dumps.
- Second review: a request from before "Lock now" can no longer finish after another window unlocks, the session is tied to the paired
  browser, `ppos vault set-aside` is the way out after a forgotten new passphrase, a file from a faster computer can be opened on
  request, a slow try no longer loses a save, and vault addresses are masked in the access log.
- New dependency: `pyrage` (MIT). Run the installer or `pip install --require-hashes -r requirements-dev.lock` after updating.

### Added: reshape the folders of your notes (B-097)

- **Drag a folder** onto another one, or onto "Areas", to put it inside with everything in it; between two folders to change the
  order. A line or a highlight and a few words beside the row say what a drop would do, also when it is not possible (too many
  levels, its own sub-folders counted, or into itself). A closed folder opens when something is held over it for a moment.
- **A folder of the same name is there already:** merge them or keep both (the moved one gets a number).
- **From the menu of a folder:** *Move to…* (also `M`, with search), *Merge into…*, *Move everything in here to…* (with the number
  of notes, and "only the notes, not the sub-folders") and *Turn into a project*. A project and the Inbox can be emptied the same
  way, and the notes of a project can get a folder of their own; the project stays, with its tasks.
- **Every step is one transaction with an exact Undo.** No text, date, version or lock changes; locked notes move sealed, and an
  open note keeps saving. Archived notes and saved views that point to a merged folder follow it.
- **Fixed:** Undo of a move brings back every note it can; one whose old place is gone goes to the Inbox, and the message says
  so. A long Shift selection includes rows that were never on screen. More than 5,000 notes move in one step. Accented folder
  names from a zip made on a Mac find the folder that is already there.

### Added: organised notes (B-073, B-074, B-066)

- **Every note has one home:** Inbox (new notes), a project, an area with sub-folders (four levels), Library or Archive.
  The five names can be changed. Existing notes: a note with a project goes to that project, every other note to the Inbox;
  nothing else about them changes. If a project or area disappears in any way, the database puts its notes in the Inbox, so a
  home is never lost. Moving changes no text, date, version or revision: an open editor keeps saving, and a locked note moves
  without its password.
- **Move notes** by dragging them (one or all selected) onto a place, with *Move to…* (searchable; it can make a new area on the
  way) from the note, from the list (`M`) or from the command menu, always with Undo. Deleting an area asks where its notes go;
  Undo brings back the folders and the notes. Archiving a project offers to archive its notes; nothing happens by itself.
- **The Notes page has three parts:** places and views, the list (title, two lines of text, date, home, tags), the editor. Sort
  by last change, creation or title; filter by star, kind, tag or words in the title and text. The keyboard works in the list
  (arrows, Page Up/Down, Home/End, `X` selects, `M` moves). The left part can be hidden, and is a panel on small screens. Only the
  rows on screen are drawn and loaded, so 5,000 notes behave like 50.
- **Saved views:** This week, By person, Not opened in 6 months, and your own (place, kind, tags, person, words, date), stored
  with your data. "Opened" is recorded from this version on; until then the last change counts.
- **Markdown vault:** the export has a folder per home (`Projects/<name>/`, `Areas/<area>/<folder>/`; before: a folder per
  kind) and the front matter names the home exactly. The import puts notes back in their homes, makes a missing project or
  area (the review lists them first), follows a file you moved to another folder, and understands `Projects`, `Areas`,
  `Resources` and `Archive` folders of other vaults. It never moves a note that is already here. Search results in the command
  menu show the home. Migration `0042_note_homes` (reversible; going back removes areas, own names and views).

### Changed: fast with years of data (B-081)

- With 20,000 tasks and 5,000 notes the links panel of a note opens in about 15 ms instead of 450 ms (120 ms instead of
  520 ms for a note titled with one everyday word), the roadmap in 40 ms instead of 105 ms, its totals in 30 ms instead of
  105 ms, breadcrumbs in 30 ms instead of 80 ms, the People page in 70 ms instead of 700 ms, a person in 50 ms instead of
  500 ms and the month calendar in 40 ms instead of 110 ms. The results are the same: `tests/integration/test_same_results.py`
  compares them with the slow versions on random data.
- Mentions of a note's title are looked up in the full-text index. Emoji newer than 2012 and a few letters are read
  differently there, so notes that contain one are always checked as well: migration `0041_note_unusual_characters` adds a
  small index of those notes.
- Fixed with more than 5,000 tasks: the month calendar showed no finished tasks and too few due ones, "Give the default
  estimate" and its count left tasks out, and a person's follow-ups were incomplete.
- A speed test in CI (B-082, `tests/integration/test_speed.py`, about 8 seconds) builds that much data and checks how much
  work 32 reads do: SQL statements, rows and SQLite steps, not time, so a busy machine cannot fail it.
  `scripts/bench_api.py` prints times on the same data.

### Changed: one place decides the current workspace (B-089, ADR-0007)

- Nothing to see: the app still opens one workspace. Inside, everything it keeps in memory for a data folder now lives in
  one `Workspace` object, and `deps.current_workspace` is the only place that says which one a request is for. This is the
  preparation for more than one profile.
- What was shared by the whole process before: a restore closed the database connections of every open data folder, undo
  was forgotten everywhere, and a failed automatic backup and the id in the device cookie were kept in modules.
- `tests/integration/test_two_workspaces.py` opens two data folders in one process and checks that nothing crosses over. It
  also fails when a new cache or lock is put in a module.
- Fixed: after restoring a very old backup, the #tags and links of its notes were only filled in at the next start.

### Changed: the web app's types come from the API (B-083)

- `python scripts/web_types.py` (or `make types`) writes `apps/web/src/lib/api.gen.ts` from the API's schema. A test fails
  when it is out of date. `lib/types.ts` keeps its names and takes 70 of its types from there, so a renamed or removed field
  is now a compile error in the web app.
- The API's schema names the possible values of a status, kind or source (28 more fields) instead of "text". The answers
  themselves are the same.

### Added: brainstorm helper, the server side (B-060)

- The local model can sort stickies into themes, suggest more ideas, and summarise a frame with every point naming the
  stickies it comes from. Points without a real sticky are left out, and figures not found in them are flagged.
- It only proposes. Nothing on the board changes until you approve, and then it can be undone. Locked boards and notes are
  never shown to the model. The buttons on the board come next.

### Added: ideas become work, the server side (B-059)

- Several board items become tasks in one step, filed in a project and under an epic or story, each item linked to its
  task. A frame becomes a note. A note's headings and lists become a mind map. The buttons on the board come next.
- Each of these happens completely or not at all, can be repeated safely when the answer got lost, and has an undo that
  leaves alone whatever was edited since or is used anywhere else, from a goal to a note in the trash.

### Added: boards in the Assistant (B-061)

- The Assistant and search by meaning find what is written on boards. Each sticky, text, frame or table is a source of its
  own, and a click opens the board at that item. Locked and deleted boards are never found, and what was indexed of them is
  removed at once. Indexing happens in the background after a board has been quiet for a while, so editing stays fast.
- The search index no longer holds up saving while it reads your data, no longer stores a note that was locked while the
  model was working on it, and is brought up to date after a restore.

### Fixed: copies of a locked note stay locked, and nothing readable is left behind

- **A copy of a locked note is locked too**: "Keep mine as a copy", "Save as new note", text kept when you leave a note,
  and text restored from an earlier session. It is encrypted from the start, so it never reaches the database, history,
  search or links as plain text. If the lock is closed, the text waits and you are told; it is saved once you unlock.
- A restored entry is removed once it is really saved, even after failed tries, so no extra copy appears later.
- Locking a note first puts back what a closed tab left. If that cannot be done, the note is not locked and you are told
  why, with a way to discard the kept copy.
- Unlocking deals with old kept text of all locked notes. Dismissing the notice says the text stays in this browser and
  offers to discard it. Assistant answers are cleared when something is locked or the lock closes, and other windows stop
  keeping readable copies at once.
- A save is no longer called a conflict when the stored text is already what you typed.
- A copy made while you press Lock is locked too, and so is a retried copy whose first answer was lost.
- Typing right after unlocking no longer shows a false conflict.
- Before you discard kept text you see its title, tags and first lines, and a copy being made from it stops. Text that
  changed since it was shown is not discarded.
- Text of a locked note that was deleted for good is saved as a locked note.

### Fixed: Scratchpad review findings
- Typing keeps the same text box (and name box) when a pad gets a new id because it was deleted, archived or changed elsewhere: no lost keys, no page shortcuts, cursor and browser undo stay. A pad name is stored as you type it.
- "Undo last clean-up" never searches for the text elsewhere: it follows the replaced part's place through later changes, and says so and changes nothing when that part was edited. A clean-up taken back with Ctrl+Z is forgotten.
- "Strip prompts" keeps the `> ` of a quote below a `$` command; it is stripped only when the command goes on.
- Steady typing is stored: the browser copy at the latest 1 s after the first unsaved key, the server at the latest 5 s.
- "Undo last clean-up" is in the Clean up menu, and Ctrl+Z takes back a big clean-up right after it.
- "Strip prompts" no longer cuts addresses such as `git@host:org/repo#v1` or `bob@x.com:#12`, leaves `# ...` lines and `$ 100` alone, and strips `> ` only below a command. "Join shell lines" adds no space where there was none and skips comment lines. "Remove duplicate lines" keeps blank lines.
- Alt+P no longer picks the pen on a board; the Scratchpad shortcuts do nothing while presenting. Alt or Ctrl with X no longer ticks a task card.
- Archive and Recently deleted page from the last row shown, so changes elsewhere do not skip rows.

### Added: move and change blocks in a note (B-065)

- **A handle beside each block**, in the margin, so it never covers text. Drag it to move the block: paragraphs, headings,
  list items (with what is under them), tables, code, callouts, embeds and blocks kept as written. Works with a mouse, a pen
  and a finger; Esc gives up.
- **A menu on the handle** (or Alt+Shift+M): turn into text, heading 1-3, bullet or numbered list, checklist, quote, code or
  callout; move up / down; duplicate; delete, with Undo. Only what loses no word is offered. **Alt+Shift+Up / Down** moves
  the block the cursor is in.
- **A toolbar on selected text**: bold, italic, highlight (`==text==`, as in Obsidian; Ctrl+Shift+H), code, link and **Make a
  task**, which keeps a link back to the note. Alt+F10 goes to it from the keyboard, Esc puts it away.
- "Turn into" says what it drops (ticks, the language of code), with Undo. Code with indents or columns is not offered as
  text, a list or a heading; a quote, callout or toggle keeps it whole. With "This item" only that item changes.
- Callouts show an icon and a name; the `[!tip]` behind it shows while the cursor is in that line.
- Each action is one Undo step and is saved like typing. If the note changed elsewhere meanwhile, nothing is moved.

### Added: fold parts of a note (B-067)

- **Fold everything under a heading** with the arrow beside it, Alt+Shift+F or the block menu (also Fold all / Unfold all).
  A folded section shows how many blocks it hides, and moves, copies and deletes as one.
- **Toggle** in the `/` menu and under "Turn into": a line that stays, with text folded away under it. It is stored as
  `> [!note]- Title`, which Obsidian folds too; GitHub shows it as a quote with all of its text.
- What is folded is remembered in this browser only. Folding never changes the note, its version or its date.
- Folded text is never out of reach: search, the browser's Ctrl+F, the outline, links to a heading, export and printing all
  get to it. The cursor never sits in hidden text, and an edit never hides what was visible. Typing over a folded part
  says how many hidden blocks were deleted, with Undo.
- A link to a heading (`[[Note#Heading]]`) now scrolls to that heading. Printing a note prints the note, without the app.

### Fixed: three ways a note's Markdown could come out wrong

- A quote whose later line starts with bold or italic text was written as `*> *text*`.
- A note that ends in HTML without a line break at the end showed an internal marker in that HTML.
- A bullet list directly above a checklist is now editable instead of being kept as written.

### Added: boards keep what you delete, and text always fits (B-051, B-052)

- **Text on stickies and shapes is never cut off silently.** It shrinks from the chosen size (S/M/L) down to a readable
  minimum; if it still does not fit, the end fades with a "..." sign. Double-click shows all of it, scrollable, and
  **Grow to fit** makes the box tall enough (one undo step). Display only: opening a board never changes or saves anything.
  Diamonds and ellipses use the room inside the curve. One pure function (`lib/boardText.ts`) is used by the canvas, the
  SVG/PNG/PDF export and the previews in notes, so they agree. Long unbroken words, blank lines, emoji and right-to-left text
  are handled.
- **Recently deleted boards.** Deleting a board is immediate and it moves to "Recently deleted" on the Boards screen
  (items, comments, pictures and locks untouched; a locked board stays encrypted and restores without unlocking). Undo in the
  toast restores it (restoring a board that is already back just returns it). Boards stay there until you pick **Delete forever**
  or **Empty trash** (both ask first); nothing is removed by age. Both send exactly the boards you were shown, with the time they
  were deleted: a board that was restored, changed or deleted again since is left alone and you are told. Pictures of a board
  deleted for good stay on disk (nothing is removed by time; a "Free up space" action is B-093). A restored board whose name was taken gets " (restored)", " (restored 2)", and so on. A board deleted in another window
  can be brought back from the "This board was deleted" screen, which also carries on by itself when the board is restored
  elsewhere (and stops waiting if the board is deleted for good); what was typed here, even in an open text box and even if the browser
  cannot store a copy, is saved into it once, and only if the board could be read again. Empty trash is sent in chunks. If a later chunk fails you are told how many were deleted and how many are left. Leaving a locked board with
  unsaved changes asks first.
  The Boards list refreshes every few seconds and when the window gets focus. Migration `0040_board_trash` (the down step is
  refused while the trash is not empty). Backups and `ppos export` include the trash.
- Text is measured in the font it is drawn in (the page's own, including Settings choices and web fonts, measured again when a
  font finishes loading); exports use system fonts for both drawing and measuring. Indentation and repeated spaces are kept.
  "Grow to fit" skips pinned items.
- Assistant: a question about a day ("today", "on Friday") lists every meeting of that day (up to 40), not the first five.
  Week bullets ignore a late server answer older than the tick just saved. Three end-to-end specs no longer depend on the date.

### Fixed: Scratchpad text safety

- **Drafts are kept per window.** Two windows no longer write over each other's unsaved text: each keeps its own
  record, all are merged when a window opens, and drafts that differ become separate pads. Records of the older
  one-slot format are still read.
- **A stale window cannot overwrite newer text.** Archive, reopen, restore and move answers are compared with what
  the window holds (taken over when nothing was typed here, otherwise both texts are kept), and archive/reopen name
  the revision (and its stamp) they are based on. After an older backup is restored, pads the server no longer knows
  or knows differently become drafts again and both versions are kept; nothing is deleted.
- **Switching windows does not paste into another pad.** A blank pad you made with + stays until you close it, and
  the Scratchpad only takes the focus when you open it or when the focus is already inside it.
- **Leaving the page.** The normal save starts at once, new pads and large pads are sent too (as far as the browser
  allows), and the browser asks first when text is neither saved nor kept on this computer.
- **A pad that cannot be saved stays open** (too large, refused) instead of vanishing into the Archive.
- **A lost answer is not a conflict.** If the server already holds exactly what was sent, the save counts as done.
- **One failing pad no longer blocks the others,** requests time out after 20 seconds, and the "kept on this
  computer" warning follows the pad it is about.
- **Clean-up undo** is remembered per pad, so it works after the panel is closed or another tab is showing.

- **Locked text stays out of browser storage.** Items of a locked board that another window deleted, and text typed in a
  locked note, are kept in the page only (it asks before you close it). Unencrypted copies left from before are kept until
  saved, restored or discarded, then removed. A board with kept copies is locked only after you decide about them. Leaving a
  locked board saves first and asks only if that fails; a locked board deleted for good can be saved as a new locked board.

### Added: boards keep what you delete, and text always fits (B-051, B-052)

- **Text on stickies and shapes is never cut off silently.** It shrinks from the chosen size (S/M/L) down to a readable
  minimum; if it still does not fit, the end fades with a "..." sign. Double-click shows all of it, scrollable, and
  **Grow to fit** makes the box tall enough (one undo step). Display only: opening a board never changes or saves anything.
  Diamonds and ellipses use the room inside the curve. One pure function (`lib/boardText.ts`) is used by the canvas, the
  SVG/PNG/PDF export and the previews in notes, so they agree. Long unbroken words, blank lines, emoji and right-to-left text
  are handled.
- **Recently deleted boards.** Deleting a board is immediate and it moves to "Recently deleted" on the Boards screen
  (items, comments, pictures and locks untouched; a locked board stays encrypted and restores without unlocking). Undo in the
  toast restores it (restoring a board that is already back just returns it). Boards stay there until you pick **Delete forever**
  or **Empty trash** (both ask first); nothing is removed by age. Both send exactly the boards you were shown, with the time they
  were deleted: a board that was restored, changed or deleted again since is left alone and you are told. Pictures of a board
  deleted for good stay on disk (nothing is removed by time; a "Free up space" action is B-093). A restored board whose name was taken gets " (restored)", " (restored 2)", and so on. A board deleted in another window
  can be brought back from the "This board was deleted" screen, which also carries on by itself when the board is restored
  elsewhere (and stops waiting if the board is deleted for good); what was typed here, even in an open text box and even if the browser
  cannot store a copy, is saved into it once, and only if the board could be read again. Empty trash is sent in chunks.
  The Boards list refreshes every few seconds and when the window gets focus. Migration `0040_board_trash` (the down step is
  refused while the trash is not empty). Backups and `ppos export` include the trash.
- Text is measured in the font it is drawn in (the page's own, including Settings choices and web fonts, measured again when a
  font finishes loading); exports use system fonts for both drawing and measuring. Indentation and repeated spaces are kept.
  "Grow to fit" skips pinned items.
- Assistant: a question about a day ("today", "on Friday") lists every meeting of that day (up to 40), not the first five.
  Week bullets ignore a late server answer older than the tick just saved. Three end-to-end specs no longer depend on the date.
### Added: Scratchpad (B-071)

- **A plain pad that never loses text.** Open it over any page with `Ctrl` + `` ` `` (or a bare `` ` `` when no field has focus),
  or use the page `#/scratch` (Think, `G X`) and the command menu. Monospace, nothing auto-corrected, Tab types a tab (Esc, then
  Tab, moves on). Tabs: new, rename (double-click or F2), reorder (drag or Alt+Shift+arrows), close (kept in the Archive, with Undo).
- **Saved honestly.** Every keystroke goes to this browser at once and to the database about 0.4 s later, one request at a time,
  retried while the server is down ("Offline: kept on this computer"), flushed when the page is hidden, recovered on the next load.
  Two windows on one pad never overwrite each other: the stale window's text goes to a new pad "... (other window)".
- **Clean-up tools** (selection, or the whole pad): trim line ends, join lines, join `\` shell lines, remove blank / duplicate
  lines, sort, straight quotes and dashes, strip `$ ` `> ` `# ` prompts, format / minify JSON (numbers kept exactly), case. Each is one
  native Undo step and also offers Undo in the toast.
- Copy all; make a note, a task or a Prompt Book page from the pad. A quiet hint appears when a pad looks like it holds a key or password.
- **Nothing is deleted automatically.** Pads untouched for 30 days move to the Archive; a deleted pad stays in "Recently deleted" until
  you choose "Delete forever" or "Empty". Pads are in `ppos export` and backups, and are never searched globally, indexed or sent to AI.
  Text is stored exactly as typed (the editor holds line breaks as LF; a pasted CRLF becomes LF in the browser). Limit 1 MB per pad.
- Migration `0040_scratch_pads` (reversible). API: `/api/scratch` (list, create with a client id, revisioned patch with 409, archive,
  unarchive, delete, restore, trash, delete forever).

### Changed: reads no longer take the database write lock (B-080)

- Reading screens no longer wait for each other or for a save. Every read now runs in its own read-only unit
  (`uow.read()`: a plain `BEGIN` plus `PRAGMA query_only`, so one consistent snapshot, no write lock, and a write by mistake
  fails loudly). About 100 read-only methods were converted; anything that can write on some path stays a write unit.
  The career matrix used to take the write lock on every view only to sync expectations; it now writes only when there is
  something to sync. With 20,000 tasks and 5,000 notes a read made while another save holds the lock went from about
  1.5 s to the same time the call takes on its own. `scripts/bench_api.py` builds such a data set and times the main endpoints.

### Changed: nothing is deleted by itself any more (B-085)

- Deleted tasks, notes and Prompt Book pages and chapters used to be removed for good after 30 days (and on every start).
  They now stay in the trash until you remove them: "Delete forever" for one, or the new **Empty trash** (asks first) in the
  notes and Prompt Book trash lists; tasks already had it. Items that are already in the trash simply stay.
- **Empty trash only removes what you were shown.** Every trash list (tasks, notes, one Prompt Book) sends the time of the list
  (`until`, the list's `snapshot`) and its `total`; the server removes only items deleted at or before that time, never one
  deleted later (reported as `skipped`), and answers 409 and changes nothing if the shown set is no longer exactly there (a
  restore plus a new delete keeps the count the same, so a count alone is not trusted). "Delete forever" on one item sends its
  `deleted_at` the same way. The rule lives in one place, `application/trash.py`, ready for Boards and the Scratchpad. A
  Prompt Book empties only its own book's trash (`DELETE /api/book-trash?book_id=...`); other books are never touched.
- **Trash lists are paged** (50 at a time, "Show more"), with the total from the server, because nothing is removed by itself and
  the lists only grow. The Backlog no longer loads the whole trash on each visit; the task list shows what you deleted, not each subtask.
- **Pages of a deleted book** are no longer invisible: the Deleted pages sheet lists them under "From deleted books"; Restore puts
  one into a book called "Recovered pages", or "Remove these" removes them.

### Added: Layouts and an edit-layout mode

- **Layouts.** The sidebar tabs and their order, the right panel, the Today widgets (place and size) and the Week lane sizes are
  now one named, versioned layout. Three standard layouts are built in and cannot be broken: Balanced (as before), Focus (few tabs,
  no side panel, one calm column) and Wide (for 2400 px and up). Changing a setting while a standard layout is on makes
  "Balanced (mine)" with a quiet Undo. Your own layouts and the workspace default are stored in the workspace settings, so they are in
  backups and `ppos export`; the active layout is per device and cached for a first paint without flicker. No migration.
- **First run.** Existing sidebar, gadget, panel and Week-size preferences become "My layout" (active), so the screen looks the same.
  The old keys stay where they are; the existing Settings controls now read and write the active layout.
- **Edit layout mode** (Settings → Layouts → Edit, Ctrl+K "Edit layout", or the button in the Today header): drag widgets by their
  title, resize on a 12-column grid with snapping, hide and bring back widgets, show / hide / reorder sidebar tabs and gadgets (Today
  and Settings stay), with Undo, Redo, Reset, Save, Save as new and Cancel. Nothing is stored until Save; a reload brings the draft
  back; leaving with changes asks. Keyboard: arrows move, Shift+arrows resize, Delete hides, with spoken announcements.
- **Settings → Layouts**: cards with a schematic preview, Use, Edit, Duplicate, Rename, Delete (with Undo), Make default, Export and
  Import as a file, New from any layout, and an optional layout per screen-size class. Ctrl+K switches layouts. Two windows editing the
  same layout keep both versions. Settings export and import include layouts. Narrow windows derive a 6-column or one-column
  arrangement from the same layout by reading order.
- **Safe with more windows and devices.** All windows of one browser follow each other, also without a connection. Every save says which
  version of the layouts it is based on (`layouts_rev`, sent back as `expected_layouts_rev`); if another device saved in between the
  server answers 409 and the app merges and saves again. The same layout changed in two places at once keeps both versions. A layout
  is only removed because you deleted it: one that is missing after restoring an older backup is put back, and if the backup holds an
  older version, the newer one stays as "... (before the restore)". Data of a newer version of the app survives every save.
- **No room is said beforehand** (60 layouts or 600 KB), and a refusal by the server is no longer shown as "will sync later". The server
  answers 422 for text or nesting it cannot store, in every settings field, and two settings saved at the same moment no longer undo each other.
- **An unfinished edit belongs to its tab.** A new tab does not join it; when the tab was closed, the next one asks "Resume editing?".
- **Folding the right panel** is remembered per browser and is not part of a layout. A small change to a standard layout goes to the
  "(mine)" copy you already have instead of making another. Undo takes back only its own change.
- **Fixed:** pressing Enter right after typing in the command menu (Ctrl+K) could do nothing; the first match is now selected at once.
- **Fixed:** while Today or the Task board was still loading, task cards could slide across their column titles.
- **Fixed:** a widget made shorter keeps its card border and scrolls inside (each Day board column on its own); Esc while dragging only cancels the drag; Cancel asks when there are changes; typing a page name in the command menu opens that page, and repeated Enter acts once.
- **Fixed:** on a slow machine, rows typed quickly into the Roadmap's add box are no longer lost: Enter, Tab, Shift+Tab and Esc wait for the row before them.
- **Fixed:** quick add, quick capture, sub-items, habits and skills take the next line while the last one is still being saved; saves go on when you leave the page, closing the tab asks first, and a text that could not be saved is offered again.
- **Fixed:** switching pages very quickly could leave the previous page, or nothing, on screen while the address showed the new one.
- **Fixed:** the new project, expectation, sprint and goal forms show “Saving…” and lock their fields while saving, so nothing typed is lost when they close.
- **Weekly tidy.** Go through the Inbox one note at a time: a suggested home and tags with the reason, Move, Other place, Leave it or Archive by key, and one Undo for all. From Notes → Inbox, Ctrl+K, and Friday's review. Works without AI.
- **Polish.** A widget arranges itself by its own width (the Meetings widget stacks its title, details and buttons when narrow; the
  day header has a compact form); a fixed-height widget fills its frame and scrolls inside; the edit toolbar sits on the frame's
  edge so what you see is the real size. In edit mode: a lifted widget follows the pointer while the others slide aside (not with
  reduced motion), Arrow Up / Down swap places, Ctrl+Z / Ctrl+Shift+Z undo and redo, Esc leaves (asking first), the app's other
  shortcuts are paused with a short reason, the page is edited in 12 columns whenever there is room (the bar says when the real page
  uses fewer) and shows the page width, and at laptop widths the gadget list is a drawer. Sidebar tabs and gadgets can be dragged
  (the arrows appear on hover and focus). Layout cards keep Use and Edit in view and put the rest in a "..." menu. Settings →
  "Sidebar & Layout" is now "Sidebar & Panels".

### Added: Roadmap, an initiative > epic > story > task outline

- **Levels.** Every task now has a level: `initiative`, `epic`, `story` or `task` (default). Migration `0037_task_kind` adds
  the column (reversible; every existing task becomes a plain task and nothing else changes). The structure is advisory:
  anything may stay at the top level, but nonsense is refused with a plain message (an initiative cannot sit under a task, an
  epic only under an initiative, a story under an epic or an initiative; tasks go under any level, and under tasks as subtasks).
  A task under a story, epic or initiative is planned like any other task (Week, Backlog, Today); only a task under a task is
  a subtask. Initiatives, epics and stories are not planned in the Week unless scheduled directly, and get no default estimate.
- **Roadmap view** (Plan group, `g h`, `#/roadmap`, also in ⌘K): an outline table with kind badges (a colour and icon each), status,
  a progress bar, done / total, estimate, dates, project and priority. Expand or collapse per row, or "Expand to" Initiatives,
  Epics, Stories or All (remembered). Columns can be hidden and resized (drag, or arrow keys on the handle). Inline add
  ("+ Epic" under an initiative, "+ Story" under an epic, ...): Enter adds another, Tab files the new row under the one
  above, Shift+Tab takes it out a level. Double-click or F2 renames. Drag a row to re-file or re-order it (before, after
  or into another row) with Undo; keyboard: Tab / Shift+Tab (indent / outdent), Alt+Up / Down (reorder). Filters: level, project,
  search, "Hide done", "Only items with open work" and "Unfiled tasks" (drag loose tasks into a story). An empty
  workspace explains the levels with a "Create an initiative" button.
- **Rollups, computed on the server** (`GET /api/tasks/rollups`, one query for the whole tree): counts by status, done and total
  estimate (an item with its own estimate stands for what is below it, so nothing is counted twice), percent complete, the
  earliest and latest scheduled day, and how many open items are overdue. `GET /api/tasks/trails` gives each item its initiative /
  epic / story; `GET /api/tasks/roadmap` the items the outline shows; `kind` filters the task list.
- **Task sheet:** an Initiative › Epic › Story breadcrumb above the title, a Level selector and a searchable Parent picker.
  Week cards and Backlog rows show a small "Epic › Story" chip when the task has such an ancestor.
- **Import:** tasks in a `ppos-import` file may set the optional `kind` (files without it stay valid and become tasks).
- Demo data has one initiative with two epics, four stories and the demo tasks attached.
- **Review fixes.**
  - Initiatives, epics and stories with a deadline no longer show up as work to plan: not in Today's "due" lists or reminders,
    Upcoming, "Plan my week", the assistant's day plan, or a sprint (adding one to a sprint is refused with a plain message).
  - The outline has its own order. Migration `0038_task_outline_position` (reversible) adds `outline_position`, filled from the
    order items already had; dragging cards in Today / Week / Backlog no longer reshuffles the Roadmap, and re-ordering the
    Roadmap no longer moves cards in the columns.
  - A task under a story, epic or initiative gets the default estimate (only a step of a task does not); a repeating task keeps
    its story, epic or initiative in the next occurrence; the Parent field is hidden for an initiative (it has none); a drag or
    Tab that the server would refuse (an epic holding stories made a story) is not offered.
  - Unscheduled initiatives, epics and stories are found by ⌘K, the dependency search, the board card picker, a project's task
    list and the search-by-meaning index; goal task lists show tasks only, like the goal's progress.
  - Deleting, restoring and purging cover every item below, however many (it used to stop at 500 children), and restoring an
    item inside a deleted epic brings back everything that was deleted with it. A very deep tree no longer breaks the rollups.

### Added: Week "Lanes" layout, adjustable sizes, and a sectioned Settings screen

- **Bullet points on Week cards (Lanes, Cards, Topics panel):** lines of a task's description that start with `- `, `* `, `• `
  or `- [ ]` / `- [x]` show as a short list under the title (three, "+N more" opens the rest); checkboxes can be ticked on the card
  (saved into the description text, with Undo). Hover or focus shows "+ point" (or press `.` on a focused card) to add a line:
  Enter adds, Shift+Enter makes it a checkbox, Esc closes. Plain text shows only a small notes mark. The task sheet continues a
  list on Enter and shows ticked items as a checklist. Settings → Week view → *Bullet points on cards*; Compact hides them.
- **Default estimate for new tasks (30 min):** a task made in the app without an estimate (quick add, Week, Today, Backlog, the sheet)
  starts with it; a typed `~45m` wins and an explicit "no estimate" stays possible; imports, demo data and checklist
  subtasks are untouched. Settings → Tasks sets it (None, 15 to 90 min, custom) and has a one-off "Give 30 min to the N open
  tasks without an estimate" with Undo. Stored with the workspace settings (no migration).
- **Estimate − / + on cards and in the task sheet:** small buttons beside the estimate (hover or focus; always on touch), keys `+` and `-`
  on a focused card or chip; clicks close together are one save and one Undo; the day's capacity moves at once. The step is 5, 10,
  15 (default) or 30 minutes (Settings → Tasks); 0 means no estimate, the most is 8 hours.
- **Lanes layout (default; Lanes | Cards switch in the Week toolbar).** Status rows (In progress incl. Blocked, Planned,
  Done) by day columns fill the window height, each cell scrolls on its own, the page does not. Drag a card to another
  day and row: both the date and the status follow, with an Undo toast. Keyboard: Space, arrows (left/right days,
  up/down rows), Space; screen-reader announcements name the day and the row. Row heights are set with draggable
  dividers (arrow keys too, double-click resets) and remembered. A bottom tray of unscheduled work (collapsible,
  resizable, searchable, chips drag onto cells) replaces the Topics side panel. Below 1100 px wide Lanes falls back to Cards.
- **Both layouts:** a one-click *Mon–Fri / 7 days* toggle at the left of the toolbar (hidden weekend days leave the
  grid so the workdays share the width; the "Weekend: N tasks" note stays); Cards now fill the window height at 1600 px and
  wider with each day scrolling inside; drag handles between days set the widths (double-click resets); a handle under the
  Cards grid sets its height; a *Show* menu hides the Topics panel and each segment; the "segments as columns" mode on very
  wide screens is now optional and off by default; *Reset layout* restores every dragged size. The toolbar wraps and no
  longer runs off the screen.
- **Display size "Auto"** grows with the screen: 14 px, 16 px from 2400 px wide, 18 px from 3200 px, 20 px from 3600 px (a chosen size still wins).
- **Settings:** a sidebar with search, a *Changed* list with a count, categories under headings (Personal, Views, Work, System)
  with coloured tiles, and Export / Import / Reset all (click again to confirm, with Undo) in the footer. One category at a time
  with a title and a one-line description; everyday settings in a card, the rest in a folded *Advanced* card whose state is
  remembered per category. A changed row shows an accent dot and a Reset link; an info button shows where it is stored and its
  default. New categories Today, Tasks, Notes & Prompt book and Boards; large live previews on Appearance and Week view;
  the content is fluid up to 1500 px with 2 (>= 1400 px) or 3 (>= 2200 px) columns. New keys are in export/import and sanitised. No backend change.

### Added: `commands/` — one-step shell scripts

- `commands/serve.sh` sets up what is missing (Python environment, web dependencies), rebuilds the web app
  only when its source changed, upgrades the database when needed (a backup is written first; set
  `PPOS_NO_AUTO_MIGRATE=1` to stop instead) and starts the app; if it is already running it opens the browser.
- `commands/install-shell.sh` adds a `ppos` command to `~/.zshrc` / `~/.bashrc` in one marked, replaceable
  block: `ppos` serves, `ppos update | build | stop | demo | migrate` run the scripts, anything else goes to the
  program (`ppos backup`, `ppos import` …). It calls the program by its full path, so it cannot recurse, and
  points out older `ppos` functions or aliases in the file.
- Also `update.sh` (git pull + build + upgrade), `build.sh`, `setup.sh`, `stop.sh` (stops only a Personal OS
  process), `migrate.sh`, `backup.sh`, `doctor.sh`, `import.sh` and `demo.sh` (demo data on port 8766).

### Added: a System Settings–style Settings screen, and a sidebar that can hide

- **Settings is rebuilt** as two panes, like macOS System Settings: a category list with a search field and coloured icon tiles (General, Appearance, Sidebar & Layout, Week view, Work & Calendar, Notifications, Gadgets, AI, Privacy & Lock, Backup & Data, Keyboard, About), and grouped inset lists on the right with iOS-style switches (`role="switch"`), segmented controls, steppers, popup menus and colour swatches. Every device-local change applies at once (no Save button); the workspace settings (time zone, hours, backups, AI, lock) save as before. Search matches labels, help text and keywords across all categories, groups the results by category and, on a click, opens the category and flashes the row; `/` or Ctrl/⌘+F focuses it. Each category has an address (`#/settings/<category>`; the old `gadgets` and `lock` sections still work). Below 900 px the category list is the first screen and a category pushes in with a "‹ Settings" button. Each device-local category ends with "Reset this section to defaults" and an Undo toast.
- **New appearance settings** (this browser only, validated when read, so old or garbage values fall back to defaults): accent colours Green, Pink, Orange and Graphite and a custom colour picker (the colour is nudged until white text on it reaches 4.5:1, and in dark mode 3:1 against the surface); font (System, Inter, Serif, Mono); base font size (12–20 px, or Auto from Display size); corner roundness (Sharp, Default, Round); motion (System, Reduced, Full, which also drives the animations and confetti); translucency (the blur behind dialogs, the hover sidebar and sticky headers).
- **Sidebar behaviour** (Settings → Sidebar & Panels): *Always shown* (default), *Show on hover* or *Icons only*. Show on hover hides the sidebar off-canvas so the page uses the full width; an 8 px hot zone at the left edge slides it in as an overlay after 120 ms and it closes 300 ms after the pointer leaves (it stays while the keyboard is inside it). It opens when focus enters it (Tab, or the new "Skip to navigation" link), Escape hides it, `[` pins it open (docked) and unpins it, and a task dragged to the edge opens it. On touch screens (`hover: none`) a small button opens it. No slide animation with reduced motion; it sits above the page and the snow, below dialogs and toasts. Icons only is a 56 px rail with tooltips on hover and focus and counts as badges. The sidebar can also be Narrow / Default / Wide, show or hide its count badges, and its items can be shown, hidden and reordered (up and down buttons; hidden items stay reachable from ⌘K and the `g` shortcuts). `[` also collapses Always shown to Icons only and back.
- **Right dock**: Always shown, Show on hover (right edge) or Hidden. Both options are also commands in ⌘K ("Sidebar: show on hover", "Right dock: hidden", "Sidebar: pin / unpin").
- **Week view** options (density, weekend, hide done, Topics panel, default topic list, focus mode) are in Settings too; **Open at launch** chooses the start view (Today by default); **Export / Import settings** saves this device's preferences as a JSON file and checks it field by field on the way in; Keyboard lists the same shortcuts as the `?` dialog (one shared list).

### Added: zoom, more themes, seasonal themes

- **App zoom** (80, 90, 100, 110, 125, 150 %) in Settings → Appearance, with a live preview, and on the keyboard: Ctrl/⌘+Alt+= / - / 0 (the browser's own Ctrl+= is left alone; listed in the `?` help). It scales the root font size, so the board canvas keeps its own zoom. Remembered per device.
- **More themes:** light palettes Paper, Mist and Sage; dark palettes Harbor and Ember. Text is at least 4.5:1 and button/field outlines at least 3:1 (`scripts/check_contrast.py` now covers them).
- **Seasonal themes** (Winter festive, Winter, Spring, Summer, Autumn, each light and dark) and "Seasonal (auto)", which picks by date and hemisphere (default from the time zone, can be overridden). Decoration level Off / Subtle / Full (Full by default): falling snow in both winters (3 depth layers, snow settled on the window top, a frost vignette or a starry sky with a faint aurora), petals in spring, leaves in autumn, a sun glow and dusk fireflies in summer; the festive theme adds twinkling fairy lights, a small tree by the logo and a snowflake burst from the checkbox when you complete a task (own toggle). Winter snow at Full falls in front of the cards as small faint flakes (own toggle; pauses while typing or dragging; below menus and dialogs), the rest sits behind the cards, never over controls, transform/opacity only, off under reduced motion.
- The theme picker shows swatches grouped Light / Dark / Seasonal and works with the arrow keys.

### Changed

- **Changed: the Week view is rebuilt as the main working view.** A status strip shows what is New, In progress, Blocked, Planned, Done and overdue
  (click a chip to focus it, the rest dims; Esc clears). Cards read at a glance: a status icon and label, project colour on the edge, priority and
  estimate on one line, titles of at most two lines; done work is one small struck-through line under a "Done · n" divider (foldable, or hidden with
  "Hide done"); in-progress and blocked work has its own colour, icon and accessible name; I and B set the state from the keyboard and a small menu
  on the card does too. Today's column is wider, past days are muted with an overdue tint, the weekend folds to a rail (setting: auto / show / fold / hide,
  with a note when a hidden weekend still holds work), meetings collapse to "3 meetings · 2h", weekly objectives are one row of pills, and
  Comfortable / Compact density is a toggle. The side panel is now **Topics** (New, Sprint, In progress, Blocked, Done). Every day has a "+ Meeting" button
  with one-click repeats (every day, weekday, week, 2 weeks, month) and the next free half-hour. **Focus mode** (`\`) hides the sidebar, gadgets and
  Topics for the widest week; the page has no width cap, and 4K screens get open meetings, an open weekend and a wider panel. Preferences are remembered per browser.


### Fixed (after the eighth review)

- **Plan my week on a Friday evening plans next week:** once the last workday's hours are over, it no longer treats that day as time left and proposes nothing; it plans the coming week, as it already did on the weekend.
### Added
- **Import from other tools.** `ppos import FILE… [--apply]` reads files in the new `ppos-import` format
  (`schemas/import.v1.json`; `--schema`, `--example`): projects, people, tasks (status, dates, start time, priority,
  estimate, tags, repeat, subtasks, dependencies, completion day), notes and meetings. The default is a dry run that
  validates the files and prints counts, matched vs created projects and people, items already imported, and every
  problem with its path. `--apply` refuses on problems or pending migrations, writes a verified backup, creates everything
  through the application services (audited, never changing or deleting existing items) and records `source + section +
  ref` in `<data dir>/import/ledger.json` so reruns and overlapping files import nothing twice. `TaskService.create`
  takes an optional `completed_at` for tasks created as done. Prompts for a coding agent (primary path) and for a local
  LLM (tasks, notes, meetings; small-model variant; synthetic fixtures) are in `prompts/14_migration/`; guide in
  `docs/importing.md`. No migration.

### Security (NM3: the device cookie could be replayed from another local port)
- **Bind secret.** The device cookie goes to every port on `127.0.0.1`, so another local server could capture it and replay
  it. Pairing now also makes a per-browser **bind secret**: handed to the page in the URL fragment of the pairing redirect
  (never sent to a server), kept in `localStorage` (per origin, port included) and sent as `X-PPOS-Bind` on every API call.
  With pairing on, a cookie without a valid bind header gets `401` (`bind_required` / `bind_invalid`). Only a SHA-256 hash is
  stored (in `devices.json`, which backups never contain); `ppos pair --revoke` / `--reset` remove it. The `Authorization:
  Bearer` token path, `/healthz` and `PPOS_REQUIRE_PAIRING=false` are unchanged.
- **Pictures and downloads** (note and board pictures, backup downloads, a document's original) use short-lived signed URLs
  (`POST /api/pair/sign`; HMAC over device, path and expiry, valid only together with the device cookie, 5 minutes).
- **Upgrade:** an already paired browser sees a one-time **Confirm this browser** step (`POST /api/pair/bind`, accepted only
  from the app's own origin and once per browser). Opening a new `ppos pair` link in a paired browser keeps its device and
  issues a fresh secret. `ppos pair --list` marks browsers that are not confirmed yet.

### Fixed (cycle 8, boards and product)
- **Text typed in a board text box that is still open is no longer lost on reload, close or Back.** A sticky, table cell or
  comment editor committed only when it lost focus; now the open text goes into the board's save and its browser copy when the
  page is hidden, closed or reloaded, and when the board closes, and counts as unsaved in the "leave site?" check.
- **`scripts/install.py --demo` follows `--data-dir`:** the demo workspace is created next to the folder you named (`<folder>-demo`), never inside your real data folder, instead of always in `~/PersonalProductivityDemo`.
- **Leaving a board no longer erases the "deleted elsewhere" text kept for it.** The clean-up of kept text ran against the
  boards list as the page had cached it, so a board made with the command menu ("board Retro") or opened from a link looked
  "deleted" and its kept text was removed at once, right after the message said leaving keeps it. The clean-up now runs only
  after a fresh list from the server, removes a board's text only when that board really answers "not found", and never
  touches a board this page has had open. The command menu also refreshes the boards list after it makes a board.
- **A delete the editor has not seen the item for is refused, not applied.** A delete sent with no revision for an item that
  exists (undo, then redo of a delete while offline) removed text another device had just restored, with no message anywhere.
  The server now keeps such an item and returns it in `kept` ("Not deleted: changed on another tab") whenever the request
  has a `delete_bases` field and no entry for the id; the browser always sends one and remembers the revision of what it
  deleted, so undo and redo of a delete, online or offline, are guarded. (A request with no `delete_bases` field at all,
  such as a script, still deletes without a check.)
- **A link with a made-up `#ppos-bind=` can no longer sign this browser out.** A secret in the address replaces a stored one
  only after the server confirms it for this browser (`/api/pair/status`); otherwise the old one stays and the fragment is
  dropped.
- **Restore after a failed save, a reload and Restore again no longer makes a second copy** (it checks for a copy with the
  same text already on the board), and after a failed save the Restore / Discard choice is shown again, as the message says.
- **Minimap:** clicking or dragging goes to a fixed place on the board (the map is framed on the items only), so clicking the
  same spot twice gives the same view; before, each click moved the view farther away.
- **People, dark theme:** upcoming and skipped meeting rows have readable contrast.
- `ppos pair --label` removes whole escape sequences (no "[31m" left over); `ppos doctor` names a command that works when
  `ppos` is not on the PATH; `ppos migrate down` without `--yes` refuses before it writes a backup; the app shows
  "Opening Personal OS..." instead of a blank page while it checks the pairing.

### Fixed (cycle 7, boards and product)
- **Restore (the "deleted on another tab or device" choice) never does nothing and never throws your text away.**
  - If the item is back already (another device pressed Undo, or both devices pressed Restore), what you typed is kept in a
    copy next to it, and the message says so. If it is back with the same text, the message says "Already restored".
  - A comment or an arrow whose item was deleted too comes back as a note (a sticky for a comment, a text note for an
    arrow's label) in the middle of the view, and the message says so.
  - What is "back" is decided from the server's current board, not from what this tab last saw.
  - The saved copy in this browser is cleared only after the server has the text. If the save fails it stays, a message says
    so, the save is sent again by itself. (Cycle 7 claimed that choosing Restore again never makes a second copy; that held only until the page was reloaded, and
    the choice was not shown again until then. Both are fixed in cycle 8.)
  - The choice has no close (X) button: the only ways out are Restore, Discard, or leaving the board (it is offered again
    next time, and announced to screen readers each time it reappears).
- **Redo and undo of text** that differs from what is stored, shorter or longer, goes through the three-way merge: a clash
  becomes a conflict copy and is never skipped.
- **The view and new or moved items stay within +/-1,000,000** (the server's limit). A sticky made in a view that had been
  pushed far away used to be refused and its text lost on reload; it is now placed at the edge of the board ("Moved back
  onto the board"), and an item the server still refuses for being too far out is moved back and saved again, with a message
  in plain words instead of "x is out of range". (The saved view that was about 1.78 million pixels out was never traced to
  one action; the view can no longer leave the limits, whatever put it there.)
- The saved "deleted elsewhere" text of boards that no longer exist, and of anything older than 30 days, is removed when
  the boards list opens. (There is no sign-out in the app: text kept for a board stays in this browser until you choose
  Restore or Discard, so it can be recovered after pairing again.)
- **`ppos doctor`** says what to do when the data is from an older version ("NEXT STEP: run `ppos migrate up`"), and the
  installer's final message puts that step before "Start it". The paths the installer prints are quoted (a home folder with a
  space no longer breaks copy and paste).
- **`ppos pair --label`** removes control characters and escape sequences from the name.
- **The old unscoped `ppos_device` cookie is no longer accepted on API calls** (it is sent to every port on this host).
  Loading the app page still swaps it for this install's own cookie, so a browser paired long ago stays signed in.
- **CI** runs with a read-only token (`permissions: contents: read`); People's "Role" input shows a visible focus ring.

### Fixed (cycle 8, notes and Prompt Book)

- A page whose chapter or section was deleted in another tab can save its text again. "Restore page" brings the page back together with its chapter or section; "Save as new page", the copy made when you leave, and the recovered copies go to the top of the book when their chapter is gone, instead of failing with "target does not exist" and trying again for ever. A copy that the server refuses is no longer retried on its own; the page says so and keeps the text, with "Retry now".
- The start-up notice says "in the trash" (and names the chapter) for a page that was deleted with its chapter, instead of "no longer exists".
- Text typed into an open page while its chapter or section was being deleted is kept: Undo puts it back, and it waits in this browser until then.
- An emoji near the 300-character title limit no longer blocks every save of a page. Titles are counted and cut by character, never in the middle of an emoji, and a pasted title that is too long says it was cut. The server answers a clear "half an emoji" refusal instead of an internal error when text has a broken character.
- Reloading a Prompt Book page that was deleted elsewhere shows "This page was deleted" with the text you typed and Restore page / Save as new page, instead of silently opening page 1.
- Prompt Book messages say "page" instead of "note", and a failed Restore page tells you whether the page is back or gone for good.
- "Keep mine as a copy" pressed twice after a lost connection makes one copy.
- The "Improve with AI" panel shows the model name as soon as it opens.
- Deleting a chapter or section asks first and says how many pages go with it; its button no longer looks like the "Deleted pages" button, and Undo returns you to the page you had open.
- A page deleted elsewhere is checked quietly, with no stream of "not found" errors in the browser console.
- A note keeps the text it was created with as a version in History, even when you edit it within the first two minutes.
- The star rating of a page can be cleared by choosing the same star again (or Backspace), and the stars work as one group with the arrow keys.

### Fixed (cycle 7, notes and Prompt Book)
- **A long Prompt Book title no longer blocks saving.** The title field stops at 300 characters, a longer one (from a paste or
  an old draft) is cut when sent so the page text is always stored, and any other refused save (422) is shown with its reason
  ("This page is not saved ...", status "Not saved") instead of "Not saved - retrying" forever. On the server a copy's base title
  is cut to fit (300 characters in all) before "(my copy 2)" is added, for pages and notes, and a page created with a title
  that is too long is cut, not refused.
- **Copies are retry-safe.** `POST /api/book-nodes` and `POST /api/notes` take an optional `client_key`; the same key (with the
  same text) within 15 minutes returns the first copy instead of a second one, so a lost answer never gives "(unsaved copy)" and
  "(unsaved copy 2)". The page's own rescue and recovery copies and the start-up notice's "Save as a new ..." send one.
- **Deleted pages:** the "Deleted pages" sheet is read fresh each time it opens (it missed a page deleted a moment before and
  listed one that Undo had brought back); the Restore buttons name their page. A failed delete says "Couldn't delete ...
  Nothing was deleted." instead of the saving message. The "deleted elsewhere" banner offers **Restore page**, and clears by
  itself (saving what was typed on top of the page) when the page is restored in another tab; no second "(unsaved copy)".
- **Chapters and sections can be deleted from the contents** (a button on the row). They go to the trash with their pages
  and sections and Undo brings the whole branch back; text typed in an open page of the branch is stored first.
- **Start-up notice:** waiting text of a page or note that was purged is still named after it (the outbox entry remembers the
  title), and a row goes away as soon as the note or page has put its text back or stored its copy.
- Accessibility: the raw block's "Edit source" button no longer says both "Show preview" and "pressed"; rating buttons read
  "3 of 5 stars" in a "Prompt rating" group.
- Not changed: HTML blocks still offer "Convert to rich text" (it explains what would be lost); the "created" version of a note
  can still be replaced by edits in the first two minutes.

### Fixed (cycle 8, work and AI)

- **Finalizing a review no longer drops the last words you typed.** Finalize first saves every section and waits for it. If a section cannot be saved (the server is busy, you are offline) the review is not finalized, and a message names the section. If another device finalized the review while you were typing, the text you typed stays on screen and in this browser, and the message says "reopen the review to save it" with a Reopen button instead of a Retry that could never work.
- **No false "changed elsewhere" after a reload during a save.** If you reload while your own save is on its way, the text that save carried is recognised as yours; you do not get a duplicated "Conflict copy".
- **Saving keeps trying.** A text that could not be saved is tried again for as long as it takes (the pauses grow to a minute), and sent at once when the browser is back online or you return to the tab. The toast says so.
- **The "saved" message is clean.** After a failed save, the error message goes away and a short "saved" message replaces it, with no leftover "sent again" or Retry. Error messages say "you're offline, or Personal OS isn't running" instead of "Failed to fetch", and the "were changed elsewhere" wording is grammatical.
- **Backups no longer silently leave out a folder they cannot open.** An unreadable sub-folder in Documents, Notes and the like now stops the backup with the folder's name, as an unreadable file already did, instead of producing a "verified" backup with files missing.
- **Restoring an older backup on a drive or volume root works.** Backups made by an earlier version could contain things like `.Trash-0` or `lost+found`. A restore now brings back only Personal OS's own items, leaves those out, and tells you which ones. The app's own `restore-epoch` file is no longer listed as "not part of Personal OS".
- **The AI number check understands more phrasings.** "Fifty thousand dollars", "4 thousand euros", "2.5 million" and "two hundred and fifty thousand" equal the figure in your records, and a date range such as "15 to 17 March 2027" or "March 15-17" is read as two dates. The check is still approximate: it misses some invented numbers and often flags correct ones (about 1 in 5), and the tooltip now says so.
- **Calendar attendees with full names link to People.** "Priya Sharma" or `priya.sharma@...` links to the person you stored as "Priya", but only when she is the only Priya in People; anything ambiguous links nobody and nobody is created.
- **Smaller:** Writing help no longer treats the ordinary words "sat", "sun", "wed" and "mon" as weekdays, and no longer warns when "about" becomes "around" or "roughly"; backup rows show seconds so backups made in the same minute can be told apart.

### Fixed (cycle 8, planning)
- **"Roll unfinished to next week" can no longer be run twice by accident.** The button (and Today's) waits while the roll
  is in progress. A roll-over that would change nothing now writes nothing: no "Nothing moved" toast with a deadline warning
  and an Undo, and the real Undo stays exact. The button says "this week" when you browse an old week, the "start times
  cleared" count no longer includes tasks that kept theirs, and a successful Undo says "Put back N tasks".
- **A late Undo never overwrites a start time or reorder made since.** Every change to a task (a reorder on the Board, a
  start time, a position) now counts as "changed since", so Undo leaves it alone.
- **A routine planned for the first time through a time slot** (for example ⌘K "move X to tue 10am") keeps its repeat date,
  like every other way of planning it.
- **Today's "Roll unfinished to …" respects deadlines like the week one:** a task due before the new day lands on its due day
  when that is still ahead, or stays put when it is due today or overdue, and the toast says so. Its **Undo is now a server
  action** with the same "changed since, left as it is" protection.
- **Screen readers:** during a keyboard drag (Today, Week, Board) the announcements use the task's title and the day's name
  ("Tuesday 8 December"), not ids and ISO dates.
- Polish: **"Plan <deadline> instead"** keeps the start time when it still fits, offers Undo, and is not offered for a
  deadline that has passed. The Undo endpoint refuses impossible states (a finished task, a planned task without a day)
  and both roll-overs and their Undo are written to the activity log. A start time sent together with "unschedule" or
  "backlog" is refused instead of silently dropped, and an empty planning PATCH no longer moves the task to the end of its
  day. The late-plan warning after capture names the task and starts with a capital letter, and "Lunch at 12 with Sam" is
  flagged as an unread time (while "Look at 3 options" is not).
- Not changed: a deadline already in the past typed without a day (`due:yesterday`) is still not flagged in capture.

### Fixed (cycle 7, planning)
- **Undo of "Roll unfinished to next week" is a server action** (`POST /api/weeks/roll-over/undo`; the roll-over answer
  carries what it needs). It puts back each task's day, state, start time and place in the day, **and a routine's own
  repeat date** (`repeat_anchor`, now also in `TaskOut`), so an Undo no longer skips a routine's next occurrence.
- **A late Undo never overwrites later work.** A task completed, re-planned or edited since the roll-over is left as it is,
  and the toast says how many ("2 tasks changed since, left as they are").
- **A routine planned out of the Backlog gets its date** (first planning of a routine with no date sets `repeat_anchor`),
  so a biweekly or monthly rule given while unplanned no longer drifts.
- **The open Backlog bar (1280-1599 px) no longer hides the days:** one compact row of fixed-height cards (at most 30% of the
  screen; Backlog and Sprint backlog side by side), cards not clipped, no title padding for the hover menu, the day headers
  scrolled into view on open, and toasts (including the roll-over one) sit above the bar.
- **Planning after the deadline is flagged.** Quick capture shows "planned after its deadline (Wed 9 Dec)" (and saves with
  the same warning), and the task sheet shows it with a "Plan <due day> instead" button (`Ship @fri due:wed`).
- **Roll-overs never land in the past.** Rolling an old week on a weekend goes to the following week; a routine's
  occurrence is on or after today; Today's roll-over of a past day goes to the next workday from today; the copy says
  "this week" or "next week" correctly (the roll-over answer has `target`). Toast grammar: "1 slower routine stays on its own
  date", "1 task would pass its deadline".
- **PATCH planning fields:** `scheduled_date: null` is refused (422, "send `unschedule: true`"); a start time on an
  unplanned task is refused; the message for mixing fields names `POST /api/tasks/{id}/move`; a start time set this way is
  audited; PATCH also takes `position`, and Undo (⌘K due, bulk moves, drags) puts the task back **in its place in the day**.
- **The task sheet shows the day a routine counts from** (read-only). ⌘K's cap hint says what to do ("Search for its name on
  its own and open it").
- **Grammar:** "Lunch at 12" (a bare hour at the end) is flagged; `due:eod` now means what `@eod` means (due today, planned
  today).
- **Touch targets and a11y:** the sprint name input, the "Show archived" checkbox, the blocker search input, and the Backlog
  "Plan for…" select (no longer truncated on a phone); Week day columns are named "Monday 7 December" for screen readers
  instead of the ISO date. Not changed: Board's "7 days / 30 days / All" buttons (the boards area) and a project add-task row.

### Fixed (cycle 7, meetings / people / growth / AI / backup)
- **Talking points (People) and the review sections can no longer lose what you type.** They get the protection notes have:
  the text is saved when the page is hidden or closed (a request that outlives the page, with the pairing header), a copy is
  kept on this device until the server confirms it (it comes back after a reload or crash), a failed save, including a 503
  while a restore runs, shows a toast with **Retry** and is retried (no uncaught errors), and a save based on older text is
  refused (409): the other tab's text stays and yours is added under a "Conflict copy" line, so neither is overwritten. The
  Role box shares the same path (it used to be dropped when typed right before the talking points). A review's text is no
  longer reset by an unrelated save.
- **Settings shows every safety backup.** They have their own group (never hidden behind newer backups), the other backups
  are paged with "Show all", and each row has its date and time, a kind badge (manual, automatic, safety before a restore,
  safety before a put back), the file name as a tooltip and a descriptive accessible name. "Last backup" never names a safety
  backup (it holds the data a restore replaced); a note says when the newest file is one.
- **A safety backup is never deleted without you choosing it.** The daily backup, a restore, a put back and changing keep-N
  no longer delete any of them (raising keep-N used to). Settings lists the ones older than 30 days (not the newest three)
  and asks before deleting exactly those ("Review and delete old safety backups..."). The "Keep only N" dialog lists the
  automatic backups it deletes, and the dialog and Settings text now say what is true. Safety backups together over 1 GB
  show a note, since nothing removes them for you.
- **Backups carry only the app's own top-level items** (its folders, `README.txt`, `note-files`, the demo marker). A foreign
  entry in the data folder (`.Trash-0`, `lost+found`, your own file on a volume root) is left out, listed in Settings, and no
  longer breaks backup or restore. A file the app cannot read now says "could not read <file>" instead of "not allowed to
  write the backup".
- **AI checker, small and generic:** amounts in thousands beside a currency ("€5.3k", "$9.6k", "12k euros") equal the written
  figure, "the 14th" is accepted when a source date falls on the 14th, spoken times ("two in the morning", "3 o'clock",
  "between 2 and 4 am", "a little after two") are read as clock times, and a weekday named without a date ("the review was on
  Thursday") is compared with the weekdays the sources give (and left alone when they name none). The in-app wording says
  the check is approximate. It does not claim verification anywhere.
- **Plan my week no longer fills the hours that are gone.** Today's room is the working time left (less meetings still to
  come and the buffer), so at 16:10 of a 17:00 day it plans almost nothing for today.
- **The goal "Your estimate" slider saves after a touch drag** (it saved only on mouse up and key up).
- **Calendar import links attendees to People** by name ("Priya Sharma", "Sharma, Priya", a lone first name) or email
  (`first.last@...`) when exactly one person matches. Nobody is created, attendee data is not stored, and a meeting that
  already has people keeps them. The demo's recurring 1:1 is linked to Priya.
- **Polish:** the writing-help warning also covers currency, weekday, before/after and hedge ("thinks" to "knows", "about" to
  "exactly") changes; "What was scheduled for Friday?" means the Friday that has passed.
- Not changed: the checker's "first quarter of 2027" gap, sums and differences, ratio words ("roughly doubled") and
  cross-sentence percentages; the checker remains approximate.

### Fixed (cycle 6, meetings / people / AI / backup)
- **Safety backups are never deleted by keep-N** (they could hold the only copy of your real work after a few restores in
  a row). The number only limits automatic backups. (Cycle 7: they are no longer removed on their own at all; you delete them.) The
  "Keep only N" dialog now counts exactly what it deletes (automatic backups) and says safety backups are not touched.
- **Restore and Put back on a volume root** swap only the app's own folders and files and what the backup brings, and leave
  anything else (`lost+found`, a trash folder, your own files) where it is. Still journalled and crash-safe.
- "Automatic backup failed" disappears after any backup that works or a backup you delete. A crash while the restore journal
  was written no longer leaves `.restore-journal.json.tmp`. An interrupted Put back is announced as a put back. Previous-data
  folders inside the data folder are created private (0700).
- **Assistant:** "What meetings did I have today?" lists today's meetings (they outrank notes touched today), and a past-tense
  weekday question ("did I have a meeting on Friday?") means the Friday that has passed.
- **AI honesty checker** (structural; it flags or stays silent and never says "verified"): possessive comparisons ("Hybrid's
  recall is 18% higher than BM25's") and "Compared with X, ..." are read correctly, and "the other way round" is said only when
  the direction is certain. Also understood now: "last Wednesday", "a week ago", "a fortnight ago", "noon", "half past two",
  "two and a half hours", "three quarters of an hour", "twice / half as long", "hundred", "hundreds of" (and dozens,
  thousands), and a month named alone ("your goal for January"). Quarter idioms ("the fourth quarter of 2026", "a quarter to
  three") are no longer false flags. A pronoun in the middle of a sentence ("... she approved it") no longer borrows the
  citation that ends the paragraph.
  The checker is a rough structural aid, not a verifier: it catches some invented numbers and misses many, and it also flags
  some correct answers. (Earlier versions of this entry quoted accuracy figures measured on cases the checker had been tuned
  on; they are withdrawn. On the latest sealed set it had never seen it missed about 38% of the wrong answers and flagged
  about 21% of the correct ones.)
- **People:** deleting a person no longer makes two failed requests. Buttons that repeat now have distinct names ("Run Plan my
  week", "Achieved: <goal>", "Expand <goal>", "3 Competent for <skill>"). The AI capture warning quotes the words and says how to
  write them ("@tomorrow 15:00"). An imported all-day event (an offsite) takes the working day out of the capacity Plan my
  week uses.
- Not changed: an upcoming meeting still carries `effective_status: "attended"` in the API (the `upcoming` flag is what the
  screens use), and `GET /api/backup` still takes the daily automatic backup while it answers.

### Fixed (cycle 6, planning)
- **Routines keep their own cadence when moved.** Each repeating task now stores the date its rule produced
  (`repeat_anchor`, migration 0035, reversible; existing open routines start from their planned or due day). Roll-over,
  "Move all to today" and drags change where it is planned, never the anchor, so a monthly, `BYMONTHDAY`, biweekly or
  every-2-weeks routine completed late still spawns its next copy on the rule's own date and phase. A new repeat rule
  restarts the anchor.
- **⌘K `due` and its Undo are one request** (`PATCH /api/tasks/{id}` also takes `status`, `scheduled_date`,
  `unschedule` and `timebox_start` together with `due_date`), so nothing is half-applied and the e2e test that polled
  between the two requests is no longer flaky (it polls both fields). `due X fri` on a backlog task no longer plans it
  for today (only due today/late does); new `clear due X`; ⌘K searches the newest 1000 *open* tasks and says so when
  that cap hides a match instead of "No open task matches".
- **Roll-over toast** stays until dismissed, keeps Undo, is shorter, and no longer counts a held task twice. Rolling an
  old week lands in the current week, not another past week; the button tooltip describes routines correctly.
- **Week at 1280-1599 px:** the Backlog is a bar fixed to the bottom of the screen (Show/Hide opens a strip of cards to
  drag up onto the days) instead of two screens down; the weekend stays visible.
- **Phones:** checkboxes, duration chips, capacity, stars, attendance buttons and add rows are at least 24 px on touch screens.
- **Capture:** `@eod` / `@eow` are deadlines like in ⌘K (`@eod` also plans today); a time after them is flagged instead of
  becoming a time block; leftover "by eod" and "at 8am" are flagged. The "showing today" toast appears only when the page
  actually moved. A start time of "0" and "On day 0" are rejected with a message. "Plan for…" is on cards in Backlog,
  Upcoming and Projects; Restore buttons in Recently deleted name their task.

### Boards and product (sixth review)

- **Text typed into an item another tab just deleted is never thrown away silently.** The "deleted on another tab or
  device" message now stays until you choose Restore or Discard, and if you leave the board or reload first, the
  choice is offered again the next time the board opens. (Correction, cycle 7: this first version of Restore could do
  nothing and still clear what you typed when the item was back already or its comment or arrow had lost its item; see
  "cycle 7, boards and product" below.)
- **A comment you have open can no longer overwrite another device's edit.** An open comment popover pauses the
  board's background check and counts as an open editor, like a sticky's text box, so what you type is merged with the
  other device's reply (a clash becomes a copy) instead of replacing it.
- **Redo or undo that puts text back no longer loses it.** If another tab changed that text meanwhile, the step's text is
  kept in a conflict copy next to the other tab's, instead of being skipped with a "part of that step was not applied" note.
  (Correction, cycle 7: this applied only to text longer than what the step found; a shorter or equal-length text was still
  dropped. It now applies to any text that differs from the stored one.)
- **The old unscoped `ppos_device` cookie is deleted** when a browser is moved to this install's own cookie (and whenever a
  leftover one is seen next to it, or the browser is paired again).
- **Keyboard focus is visible** on the borderless inputs (Upcoming's "Add to day", the Prompt Book title and page, Today's
  objective, and the other inputs that hid the outline).
- **The Prompt Book has a heading** (`h1`).
- **Undo right after a refused delete** says "That delete did not happen" instead of "Nothing to undo".
- **`ppos pair --label "work laptop"`** names the browser the link signs in (shown in `ppos pair --list`).
- **`scripts/install.py --no-env`** prints the commands with `--data-dir`, because that option does not save the folder.
- **CI:** every GitHub Action is pinned by full commit SHA (the version tag is in a comment), and the install smoke test pairs
  a browser and calls an authenticated API (`/api/boards`), checking an unpaired client gets 401 and a pairing link works once.
- Not changed: the installed app is still an editable install (it reads its migrations and web files from the folder);
  the per-origin header secret for other local users (NM3) is a separate change.

### Notes and knowledge (sixth review)

- **A rescue or recovery copy that fails no longer loses text.** When a note or Prompt Book page is closed with unsaved
  text and the note moved on meanwhile, the saver and its outbox entry are only let go once the "(unsaved copy)" is
  stored. If the create fails (offline, aborted, 5xx) the entry stays, a toast says so, and the copy is retried with a
  growing delay, at once when the browser is back online, and from a "Retry now" button. The same for the copy made when
  a note or page is opened and its text could not be put back. Prompt Book rescue also works when the page is not in the cache
  or was deleted elsewhere.
- **A note or page never says "Saved" while text sits only in this browser:** the indicator reads "Not all saved —
  earlier text is waiting" with a banner until the copy is stored. The recovery panel's **Open** works when the note or page
  is already open (it runs the recovery again).
- **"Save as a new note" in the recovery panel keeps every tab's text.** A note typed in two tabs used to keep only one of the
  two texts and delete both entries; now each different text becomes its own "(recovered)" note and an entry is removed only
  once its text is stored. Rows go away after Restore / Save as new, and a Prompt Book page that was deleted can be restored
  from the panel or its text saved as a new page (the trash remembers its title and book).
- **Raw blocks (kept-as-written):** a paragraph that starts with a space is a paragraph, not a raw block; Ctrl+End /
  Ctrl+Home go to the line after / before a raw block; text typed over a selected raw block goes into a new paragraph after
  it instead of being dropped; **Enter now starts a new line after the block** (it used to open the source, so typing landed in
  the table's last row) while F2, a double-click or the button open the source, and **Esc leaves the source field**. A change
  from another tab or pane never replaces the source field the cursor is in (it waits until you leave it, or your next save is a
  conflict you decide on).
- **Prompt Book:** copies ("my copy", "unsaved copy", "recovered") are numbered by the server under a lock (`copy_label` on
  `POST /api/book-nodes`), like notes. **Deleting a page, section or chapter moves it to a trash for 30 days** with Undo and a
  "Deleted pages" list (migration 0036, reversible; `GET /api/book-trash`, `POST /api/book-trash/{id}/restore`,
  `DELETE /api/book-trash/{id}`). Every create has a catch.
- Polish: History shows one row for two versions with the same text ("same text as v3"); deleting a raw block that began a
  note leaves no blank first line; "The file is empty" starts with a capital.

### Fixed (cycle 5, meetings / people / AI / backup)
- **Backups work when the data folder's parent is not writable** (Docker bind mount at `/data`). Scratch and restore
  files go inside the data folder (`.staging-*`; set `PPOS_STAGING_DIR` to use another folder for backup scratch). On a
  mount point, where the folder cannot be renamed, a restore swaps the folder's *contents*; it is journalled
  (`.restore-journal.json`), recovered on start-up, and Put back works. `GET /api/backup` no longer fails with a 500:
  Settings shows an error state, and a failed automatic backup is shown there and in the connection banner.
- **Previous-data folders:** Delete asks first and says whether a checked backup of that data exists.
- **Backups:** errors are readable (disk full, no permission, folder in use); old and safety backups can be deleted;
  keep-N now covers safety backups too (manual backups are never pruned). A restore killed during the final check
  shows a notice at the next start.
- **Assistant:** "when did I last meet X" ranks by recency and always includes the person; "tomorrow", "next week"
  and weekday questions list that day's meetings even without notes.
- **AI honesty checker:** also understands number words (once, twice, a dozen, half), flags wrong operands and
  direction ("less" vs "more"), no longer lets a sentence starting with "it/they/this" inherit the paragraph's
  citation, and stays quiet on correct end times, differences, averages and days-apart. Still structural: it flags or
  stays silent and never says "verified". (A rate quoted here earlier was measured on cases that are now part of the
  test suite, so it is withdrawn; see the cycle 6 entry for what a new held-out set showed.)
- **AI capture** keeps your own words (task description, meeting note or note body) and warns when the line lost a
  time or date you wrote. Multi-day all-day events show on each day ("X (day 2 of 3)"). Deleting a person can be undone.

### Security
- **Pairing is required by default.** Other people who use the same computer can no longer open the app: a browser gets in only
  through a **one-time pairing link** (valid once, for ten minutes). `ppos serve` opens your browser with one, so
  you notice nothing; `ppos pair` prints a new link for another browser or device, `ppos pair --list` shows the paired
  browsers, `ppos pair --revoke <id>` signs one out and `ppos pair --reset` signs everybody out. The links are masked in
  the access log. `PPOS_REQUIRE_PAIRING=false` is an explicit opt-out meant for automated tests. After upgrading, the
  first start pairs your browser again.
- **Cross-site requests:** the `Origin` of a state-changing request must be this server's own scheme, host **and port**.
  A page or dev server on another localhost port could previously write into your data.
- **Local reverse proxy:** the loopback cookie (only with the opt-out above) is given only when the Host header is
  `127.0.0.1`, `localhost` or `[::1]`, never for a configured host name.
- Releases run the whole test suite (backend, web, install, end-to-end) before anything is built, and the release notes are
  this version's changelog section. The checksums (`SHA256SUMS`) detect damaged downloads; signing the files is up to the owner.
- `ppos restore` of an encrypted backup without a terminal now says to pass `--passphrase-file` (also available for
  `ppos backup --encrypt`) or set `PPOS_BACKUP_PASSPHRASE`.

### Fixed
- Scratchpad clean-up tools act on whole lines (the final line break is kept), "strip prompts" is careful with `#` and root prompts, and shell lines are joined only after an odd number of backslashes.
- Scratchpad: long pads edit quickly (the local copy of a pad over 100,000 characters is written after a short pause, on blur and when the page hides); Alt+P (or Ctrl + the key left of 1) opens it.
- Scratchpad archive and trash page beyond 200 with true counts, search finds "Über"/"über" and goes by POST so the words stay out of the access log, "Empty" deletes exactly the listed pads (409 if the list changed), ids allow only letters, digits, `-` and `_`, and positions must be finite numbers.
- Restore from the command line now raises the restore number too, so open browsers no longer take newer pads for ones deleted for good; any different number counts as a restore. A pad reopened in another window stays open after a restart, and a recovered draft takes the server's number once the server agrees.
- Scratchpad: typing in one window no longer makes "(other window)" copies when a refresh overlaps a save; a full disk keeps the last good draft; "Delete forever" holds across windows; the automatic archive is no longer undone by a date-spelling mismatch; a third window follows newer drafts during an outage; drafts that differ only by title are both kept; a pad reopened elsewhere comes back as a tab.
- **Notes and knowledge, round 5** (a selected raw block can no longer be replaced or removed in one gesture):
  - Paste over a selected kept-as-written block now goes to a new line **after** it, ⌘/Ctrl+Enter no longer turns it into a hard
    break, and cut, select-all + Delete, a typed replacement or any other change that would remove a block waits until the note
    has been kept as a version (`before raw delete`), then happens (and does nothing if you typed on in the meantime). Quote and list
    commands leave such a block alone.
  - The block says **why** it is kept ("…because row 1 of its table has 3 cells and the header has 2"), shows the table cell its
    preview used to hide (marked), opens its source on **double-click or Enter** (a key hint shows while it is selected; Esc, or
    Shift+Enter, moves on to a line after it, and adds a new line when the next block is not a paragraph, e.g. another raw block).
    Raw HTML blocks have **Edit source** and **Convert** as well.
  - **Convert** warns when words, table cells, footnote text or `\( maths \)` would be lost (the button then reads "Convert anyway"), and
    refuses when the result would come back as a kept-as-written block (it would change nothing). The dialog keeps Tab inside it.
  - The start-up notice lists each waiting note or **Prompt Book page** by title, opens each one, offers **Restore from trash** or
    **Save as a new note** for a trashed or deleted note, and any entry can be dismissed (it comes back only if its text changes).
  - ⌘K document matches are highlighted instead of showing control characters, and real `[brackets]` in snippets stay.
  - Inline `#tags` show on the note itself. Copies ("my copy", "unsaved copy") are numbered **on the server**, under one lock, so two copies
    made at once never share a title. `<https://…>` and `<me@x.org>` keep their angle brackets. An embedded note is as tall as its text.
- **Planning, round 5:**
  - **Today and Week follow the clock.** A tab left open overnight (or a laptop that slept) moves to the new day at midnight
    and when it becomes visible or focused again, if it was showing today; new tasks are no longer filed under yesterday.
    What you are typing stays. Someone browsing another day or week is left there.
  - **⌘K "move X to eod/eow" Undo** puts the deadline back too, and the task is planned on its due day instead of being left
    after it. The toast says which deadline was overwritten. There is a plain `due X fri` command, and a command that
    does nothing says why ("not a day I know", "no open task matches").
  - **Week roll-over keeps routines on their own dates.** Daily and weekly routines go to their next occurrence counted from their
    own date (weekday and every-other-day phase kept). Monthly and every-other-week routines stay on their own date, are
    never skipped or shifted, and are listed in the toast. The counts are honest ("moved" is what reached next week, "kept on
    their due day" is separate) and spreading uses the same buffered capacity as Today.
  - **Week grid at 1280-1599 px** shows all seven days in readable columns (the Backlog tray sits under them); the side rail is
    for 1600 px and up.
  - Backlog Shift-click: a second range selects everything between. Keyboard drop from the Week tray keeps focus on the card
    (also for cards below the first). The due-today reminder includes work planned for another day and also fires when the app
    is opened later in the day. A "from completion" repeat on a day of the month finished early waits for next month.
  - **One date grammar** for capture and ⌘K: `@eod`, `@eow`, `due:eod`, `due:eow`, `@noon`, "every other day/week/month/Friday".
    A repeat that is not understood ("every last friday", "every year") and an impossible date ("@feb 30") are flagged.
  - Polish: "Plan for…" lists the days of the week on screen, no longer covers the title, and is also on the Today backlog tray;
    "Move all to today" says how many start times it cleared; start-time fields read "9", "930", "9am" and say when they
    cannot read one; the repeat editor can set "on day N of the month".
- **Round 3 of the delivery review:** notes and boards keep one offline copy per tab (a save in one tab
  never clears another's unsaved text), conflict actions use what is on screen when they finish, undo never
  reverts another tab's changes, the Prompt Book has conflict checks, file names are no longer turned into
  links, and blocks the editor can't hold exactly are kept verbatim. Date fields save only complete dates;
  drops outside every column do nothing; due dates show in Today, Upcoming, Week and the weekly review.
  Claim checks are structural only (no source / unknown source / number not found) and never judge wording.
  Restores pause writes so the safety backup holds every saved change; other tabs are told to reload.
  Pairing is required by default (`ppos serve` opens a one-time link); existing browsers pair once again.
- **Boards, no typed text is lost** (third QA round, checked with a randomized three-tab test of about 1,100 actions):
  the browser copy of unsaved edits is kept **per tab**, and a tab that closed or crashed has its copy replayed by the
  next tab that opens the board (never by two at once, and one tab's save never clears another's); text typed while a
  conflicting save is in flight goes into the copy as well; an arrow label in a conflict is kept in a note beside the arrow
  and **Use mine instead** really applies it; undo only reverts what this tab did, never another tab's changes or items;
  a tab moves on to the other tabs' changes after its own save; Delete removes exactly what is selected; two tabs editing
  different cells of one table both keep their cells; conflict copies do not double the votes; a save without a base
  cannot overwrite newer text; a board that cannot be loaded shows **Try again**; arrows and comments are reachable with
  Page Down / Page Up, and focus moves to a neighbour after Delete.
- **Boards, two tabs:** saves are now a field-level three-way merge ([docs/specs/board-sync.md](docs/specs/board-sync.md)).
  Moving, resizing or recolouring an item in one tab no longer throws away text typed in another, in either
  order; only a real clash on the same text is a conflict, and then your text is kept in a copy next to the
  other version. Votes add up and style settings merge key by key. An item deleted elsewhere is reported with
  a **Restore** option instead of vanishing. A board deleted elsewhere closes with a clear message (no endless
  retries); opening a board during its 8-second delete window cancels the delete.
- **Boards, unsaved edits:** the browser copy of unsaved edits is kept up to date as you work, survives
  leaving the board, a crash or a server outage, is merged (never blindly applied) when you come back, and
  "Restored your last edits" appears only when something was really restored. The error screen no longer
  reloads the page while edits are unsaved or the server is down.
- **Boards, big changes:** saves go out in chunks of 500, so moving a 3,000-item selection takes seconds.
- **Boards, keyboard and screen readers:** items can be reached with Tab and the arrow keys, are named
  ("Sticky note: …"), Enter edits, Delete removes, `N` adds a sticky in the middle of the view, Escape leaves,
  and actions are announced.
- **Pairing lasts and is separate from the API token:** a paired browser stays signed in for about a year;
  the link uses its own pairing code (rotate with `ppos pair --reset`, which signs every paired browser out)
  and one link is printed per network address. Docker's health check works (`/healthz`).
- Text meets WCAG AA contrast (4.5:1) in every theme, including the coloured chips, priority flags, status and
  error text, icons, keyboard hints, avatars and project initials: they use dedicated `--red-text`…`--blue-text`
  colours that `scripts/check_contrast.py` checks over every surface and over each chip's own tint (it checks the
  colour pairs that are drawn, not just the base tokens); dark-mode shapes and
  table headers no longer glare; the diamond has an outline; the sidebar items are real links; the service
  worker deletes the previous release's cache; toasts stay out of Present mode.

- **Notes never lose or change text:** code blocks containing backticks, maths blocks, headings 4–6,
  lines after Shift+Enter and table alignment survive editing (53 real-world samples round-trip in tests);
  ⌘S, Improve and "keep a version" are checked against edits made in another tab; a slow background refresh
  never puts old text back and is not part of Undo; typing after a link no longer extends it; Improve keeps
  formatting and links; a note deleted elsewhere while you type offers Save as new note / Restore; text typed
  during a save survives a reload.
- **AI honesty:** the check is structural, not a judgement of wording. It compares figures (numbers, dates,
  times, number words) and flags a claim whose figure appears in no cited source; it does not check names,
  roles, verdict words or meaning. The app never calls an answer verified: it shows the source sentence
  behind each claim and asks you to check.
- **Meetings:** a moved calendar meeting updates in place; one cancelled in the calendar is marked cancelled;
  deleting a meeting can be undone; ending a series keeps meetings with your notes; Prep 1:1 updates one note.
- **Planning:** the Week opens at the top; phone layouts apply; one Escape closes only the top dialog;
  overdue repeating tasks move to the next date after today; task descriptions save while typing; capture
  understands explicit years, times after dates and `due:` dates.
- Knowledge search finds documents however many notes match; Notes, Knowledge and the Prompt Book use a
  list-then-detail layout below 860 px wide.

### Boards and product (fourth review)
- **Boards: a save that the server merged with another tab's change now shows the merged item in the tab that saved**, and the
  next edit there is based on it. Before, that tab kept the old values on screen, and its next edit of the item (a table cell,
  votes, a move, a colour, also an undo) sent them again and silently erased the other tab's change. An edit typed while the
  save was running is put on top of the merged copy; the same text typed in both places is kept in a copy, as before.
- **Boards: deleting an item that another tab saved after you last saw it no longer wipes that tab's text.** A delete carries the
  revision you saw; if the item changed since, it is kept (with its arrows and comments), shown with a "Not deleted: changed on
  another tab" message and a *Delete anyway* button. The same applies to deletes kept in the offline copy and replayed after a reload.
- **Boards: undo and redo never revert another tab's move, colour, size or style, even in a tab that has not yet seen it**
  (the server skips what no longer matches what the step expects), and a table cell can be undone when another tab changed a different cell.
- **Offline copy of a board survives a killed browser:** it is mirrored into IndexedDB (durable) as well as localStorage,
  which the browser writes to disk only after a few seconds.
- **Security:** the Vite dev port (5173) is no longer trusted by default (a page or dev server on it could write into your data);
  it is trusted only with `PPOS_DEV=true`, and `npm run dev` needs neither. With pairing on, the API token is accepted only in the
  `Authorization` header (an old `ppos_token` cookie could not be revoked and is now ignored and cleared).
- **Pairing:** `ppos serve` opens a new link on every start, and each used to add a new device, so after 50 starts other devices
  were signed out. A browser that is already paired now keeps its device; the list never evicts silently (at 50 a new browser is
  refused with an explanation until one is revoked). The wrong-code brake is per client address, so one noisy client can no longer
  block everybody. An old, used or expired link shows a page (not raw JSON) and takes an already paired browser straight to the app.
  A browser that never paired says "isn't paired yet" instead of "Signed out". The device cookie is `Secure` behind an HTTPS proxy.
- **Backups no longer contain the API token or the list of paired browsers**, and a restore keeps this install's live ones, so
  restoring cannot bring revoked browsers back (documented in docs/data-and-backups.md).
- `ppos serve` on a port that is already in use stops with a clear message: it no longer opens a browser against the other process
  or deletes the running server's `server.json`. Pairing links are made and printed only for someone looking at a terminal
  (never in the log of a service or container, and not with `--no-open`).
- The installer's check uses the data folder from the kept `.env` (an upgrade no longer shows "database: not created yet").
- Contrast: four pairs that failed AA (the key hint in *New capture*, the "Overdue" label, the Meetings priority numbers, the
  project initial on a mid-tone colour) are fixed and `scripts/check_contrast.py` covers them.
- Docs: reverse-proxy Host requirements, an "Upgrading (Docker)" section, the threat model's CSRF/CORS text.

### Boards and product (fifth review)
- **Boards: a text box that is open when your own save comes back merged can no longer overwrite the other tab's text.** The
  box keeps what you are typing, but the item stays based on the revision the box was started from, so the next save is
  merged by the server (a table cell by cell) or kept as a copy next to the other tab's text ("Edited in two places at once").
  This also covers a table cell that is open.
- **Boards: undoing a drag or a resize moves only that item back.** The undo step now holds just the dragged items' position and
  size; another tab's text or colour that arrived while you were dragging can no longer be reverted by Ctrl+Z.
- **Boards: deleting an item never wipes an arrow or comment another tab added or edited on it.** The server keeps an item
  whose arrows or comments it was not told about (or that changed), keeps the item of any kept arrow or comment, and never
  deletes anything it reports as kept. The message names what stayed and keyboard focus moves to the kept item.
- **Boards: a move, a vote or a colour change made in another tab no longer blocks a delete.** Only a change to what the item
  says (text, kind, card, arrow ends) or something new attached to it keeps it. Your own save whose answer was lost no longer
  makes your delete say "changed on another tab".
- **Boards: the offline copy is filled before "Saving…" is shown and holds the deletes that are in flight**, so a browser that
  dies during a stalled request keeps the typed text (it used to be empty for the whole request).
- Boards: the "Not deleted" and conflict messages go when you open another board; the save on closing the page keeps the undo
  guard; when the server leaves part of an undo alone, the tab says "Part of that step was not applied".
- **Security: the device cookie is per install** (`ppos_device_<install id>`). Two copies of Personal OS on two ports no longer
  sign each other out or add a device each time one starts; a cookie made by another install is ignored. Browsers paired by
  earlier versions stay signed in. Cookies are shared by every port on `127.0.0.1`, so a page served by another program on
  another port still receives the device key: docs/threat-model.md (T3) now says so, with what to do about it.
- `ppos serve` and `ppos doctor` (and the diagnostics report) warn when `PPOS_DEV`, `PPOS_CORS_ORIGINS` or
  `PPOS_REQUIRE_PAIRING=false` is set; `ppos doctor` shows the number of paired browsers; `ppos pair --list` shows when each
  browser was last seen.
- Docs: backups made before this version still hold the API token and device list (what to do); the pairing brake and a valid
  code from a braked address; board-sync spec for all of the above.

### Notes and Prompt Book (fourth review)
- **Prompt Book:** text typed offline and restored after a reload is shown in the page (it used to be saved but hidden, and the
  next keystroke wrote the old text over it); History keeps a version of the recovered text.
- **Raw blocks** (Markdown kept as written) show as a rendered preview with *Edit source* and *Convert to rich text* (which shows what
  would change and keeps a version first). Backspace / Delete next to one select it, a second press deletes it after a History version
  ("before raw delete"). A note that is a single raw block has a line to type in before and after it. Fewer blocks are raw: tab
  indents, `>>` quotes, lazy lines, `**_x_**`, `<br>` and two-space or backslash hard breaks are kept as written or normalised.
- History says why each version exists (autosave, ⌘S, before improve, before restore, before raw delete…); ⌘S always adds a version.
  Migration 0034 adds the label and keeps `#tags` written in a note's text next to its tags, so lists and counts find them.
- CRLF line endings and a byte-order mark are kept per note on import, edit and export; an untouched re-import changes nothing.
- A note found in the unsaved-text outbox at start-up is announced ("Unsaved text from an earlier session is waiting"); copies get
  numbered titles from a fresh server list; a click on a link to a missing note asks before creating it; embeds appear under the
  paragraph that holds them; `#/notes/graph` opens the graph and `#/notes/trash|titles|tags` say "Not found"; the export says how
  many locked notes were left out; SVG paste explains itself; "+ New" is no longer clipped; a blocked remote picture shows a clear
  placeholder.

### Added
- Restore a backup from Settings (a safety backup is made first); automatic daily backups are on by default (keep 7).
- Paste or drop pictures into notes; a note Trash with Undo; vault re-import shows a preview and never overwrites newer edits.
- Backlog Select mode for bulk changes (dates, priority, project, delete) with Undo; "Repeat from completion".
- `ppos pair`, `ppos uninstall`, `ppos doctor --report` (redacted diagnostics for support), `PPOS_BACKUP_DIR`.
- [docs/licensing.md](docs/licensing.md): the LGPL and dual-licensed packages, for legal sign-off.

## [0.1.0] - 2026-12-06

First release.

### Added
- **Planning**: Today (progress, objective, capacity warning, top priorities, end-of-day review, journal),
  Task board (Backlog, Planned, In progress, Blocked, Completed), Upcoming, Week and Sprint (burndown,
  scope changes, roll-over), Backlog and Projects & Areas, repeating tasks, subtasks and dependencies,
  any-length estimates, undoable deletes (30 days), timeboxing on a day timeline, reusable checklists,
  habits and streaks.
- **Meetings and time**: read-only Outlook `.ics` import, meetings you add yourself (one-off or
  recurring), call log, value ratings, meeting versus focus time, time per person and topic,
  People pages, reminders.
- **Notes**: rich-text editor storing Markdown, autosave and version history, `[[wikilinks]]`, backlinks,
  graph, templates, tags, starring, side-by-side panes, Mermaid and maths, embeds, callouts, `/` menu,
  Obsidian-compatible vault export and import, "Improve" with a local model.
- **Boards**: infinite canvas with stickies, text, shapes, frames, attached arrows, live task/note
  cards, freehand pen, images, tables, comments, dot-voting, align and distribute, pin in place,
  find, minimap, present mode, kanban and mind-map layouts, templates, export to PNG, SVG and PDF,
  import from Miro (CSV, JSON), copy and paste between boards.
- **Knowledge and career**: documents (PDF, Word, text) with page-level search, OCR for scans through
  a local model or Tesseract, extracted facts with verbatim provenance, career framework, goals,
  skills, periodic reviews, insights, cited assistant answers, Prompt Book with AI improvement.
- **Workflows**: propose-only weekly planning, weekly review preparation and promotion evidence packs.
- **Local AI** (optional): any OpenAI-compatible server on your machine; nothing leaves it.
- **Privacy and safety**: data folder outside the repository, password lock for notes and boards
  (AES-256-GCM), verified and optionally encrypted backups, full JSON export, per-install API token
  with Host/Origin checks, pairing link for network binds, Content-Security-Policy.
- **Delivery**: installs with Python only (`scripts/install.py`), installable web app, light and five dark
  themes, `ppos` command line (`serve`, `migrate`, `backup`, `restore`, `export`, `demo`, `doctor`,
  `token`, `--version`), gzip-compressed assets, THIRD-PARTY-NOTICES and SECURITY.md.

### Fixed (delivery review)
- The API token is no longer handed to every client that requests the page (see the threat model).
- Boards: oversized text and pen strokes are repaired instead of blocking saves; edits made in
  two tabs are merged or refused with a message instead of silently overwriting each other;
  edits survive a quick reload; an idle lock hides an open locked board; export text wraps inside
  its shape; pasted spreadsheet cells with quotes and line breaks are read correctly; deleting a
  board can be undone and removes its pictures.
- The app shows a message instead of a blank page when a file fails to load or the server is not running.
- Settings are read from the install folder or a per-user file, not the current directory.
- Planning: lists are no longer cut at 200 (true counts and paging); the task panel saves on Esc
  or click-outside; the time zone is detected on first run; quick capture can't double-submit and
  asks before discarding text; roll-over goes to the next working day; reviews autosave; a
  "Blocked by" picker; projects can be renamed, archived and deleted; dialogs keep keyboard focus;
  bulk actions can be undone; "Delete forever" and "Empty trash".
- Meetings and people: re-importing a calendar never hides meetings you touched or past ones and
  asks before removing any; meetings have notes and can be edited; people can be renamed and
  deleted; "Plan my week" on a weekend plans the next week; backups from Settings ("Back up now",
  optional daily backups).
- AI: every sentence of an answer or review draft must be supported by what it cites; unsupported
  ones are highlighted and the answer is marked "partly grounded". The assistant also searches
  meetings, people, goals and reviews. Errors are written in plain language.
- Notes: table cells may contain `|`; images survive editing; two editors on one note detect the
  conflict and ask; renaming while typing no longer re-points links; "Improve" never overwrites the
  wrong text; ⌘S and "keep a version" always save a version; failed saves keep the text and retry;
  Markdown from Obsidian keeps HTML, footnotes, front matter and line breaks; locked notes no longer
  leak into the Prompt Book or search; vault import updates instead of duplicating.
