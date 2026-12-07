# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the project uses [Semantic Versioning](https://semver.org/). Schema changes are explicit
migrations (`ppos migrate up`); a backup is taken first.

## [Unreleased]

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
  stays silent and never says "verified". Measured on held-out cases: miss rate 4-5%, false flags 0-5%.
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
