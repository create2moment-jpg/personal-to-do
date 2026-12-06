# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the project uses [Semantic Versioning](https://semver.org/). Schema changes are explicit
migrations (`ppos migrate up`); a backup is taken first.

## [Unreleased]

### Fixed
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
- Secondary text meets WCAG AA contrast in every theme (`scripts/check_contrast.py`); dark-mode shapes and
  table headers no longer glare; the diamond has an outline; the sidebar items are real links; the service
  worker deletes the previous release's cache; toasts stay out of Present mode.

- **Notes never lose or change text:** code blocks containing backticks, maths blocks, headings 4–6,
  lines after Shift+Enter and table alignment survive editing (53 real-world samples round-trip in tests);
  ⌘S, Improve and "keep a version" are checked against edits made in another tab; a slow background refresh
  never puts old text back and is not part of Undo; typing after a link no longer extends it; Improve keeps
  formatting and links; a note deleted elsewhere while you type offers Save as new note / Restore; text typed
  during a save survives a reload.
- **AI honesty:** claims are checked clause by clause against the best-matching source sentence (negation,
  numbers and dates, names and roles, verdict words like "accurate"); the app never calls an answer verified —
  it shows the source sentence behind each claim and asks you to check.
- **Meetings:** a moved calendar meeting updates in place; one cancelled in the calendar is marked cancelled;
  deleting a meeting can be undone; ending a series keeps meetings with your notes; Prep 1:1 updates one note.
- **Planning:** the Week opens at the top; phone layouts apply; one Escape closes only the top dialog;
  overdue repeating tasks move to the next date after today; task descriptions save while typing; capture
  understands explicit years, times after dates and `due:` dates.
- Knowledge search finds documents however many notes match; Notes, Knowledge and the Prompt Book use a
  list-then-detail layout below 860 px wide.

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
