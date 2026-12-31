# Personal Productivity & AI OS

A local-first personal work operating system: plan the day, run the week and
sprint, capture notes and ideas, think on whiteboards, and (optionally) use a
**local** LLM over your own private data to write, review and track career evidence.

> **Status:** version 0.1.0. Tasks, Today, Week and Sprint, meetings and time, notes, boards,
> the Prompt Book, documents and Knowledge, goals, skills, reviews, the assistant and local-AI
> features are all implemented and tested; live calendar sync is deliberately not included
> (calendar import is file-based). See [CHANGELOG.md](CHANGELOG.md), the
> [backlog](docs/backlog.md) and [docs/roadmap.md](docs/roadmap.md).

## Show it to someone

After [installing](#quick-start): `ppos demo` creates a separate workspace with realistic,
synthetic data, and `ppos --data-dir ~/PersonalProductivityDemo serve --open` starts it.
(From a development checkout: `make setup && make build && make demo`.)

Open the address it prints (http://127.0.0.1:8765 unless that port is taken). A "Demo data" badge makes it clear nothing is real;
your own workspace is never touched (`ppos demo` uses its own folder even when
`PPOS_LOCAL_DATA_DIR` names yours). Try: drag a backlog card onto the board,
press `c` and type `Prep review #demo !1 ~45m @tomorrow`, press `Ctrl/⌘ K`, open Notes.

## Principles

- **Your data stays yours.** Everything private lives in `PPOS_LOCAL_DATA_DIR`
  (default `~/PersonalProductivityData`), outside this repository. The app
  refuses to run otherwise, and a pre-commit/CI guard blocks database files,
  documents and secrets from ever being committed.
- **Deterministic core, AI as assistant.** The app works fully without an LLM.
  With a local AI model switched on, it only *proposes*; changes are reviewed and audited
  ([ADR-0004](docs/adr/0004-ai-proposes-application-decides.md)).
- **Safe upgrades.** `git pull` never touches your data. Schema changes are
  run by `ppos serve` as it starts (or `ppos migrate up`), backed up first and reversible.

## What works today

- **Premium feel**: light theme plus five dark palettes, six accent colours, compact mode,
  optimistic updates with undo, smooth animated drag and drop that also works
  from the keyboard, command menu, live capture preview, responsive to phone width.
- **Today**: greeting, progress ring, daily objective, capacity stat that warns
  when you overcommit, drag/drop board (Planned → In progress → Blocked → Done),
  top-3 priorities, overdue and due-but-unscheduled lists, roll unfinished work to
  tomorrow, end-of-day review, daily journal.
- **Gadget dock** on every page: clock with working-day progress, today's
  meetings (next one with a countdown), a month calendar (meetings, planned and
  due work per day — click a day to open it), up next, top priorities, call
  timer and recent calls, focus timer, and a quick Ask box. Collapse it to a slim
  strip (each page remembers); on laptop-width screens it opens as a drawer.
  Choose and order gadgets in Settings → Gadgets.
- **Settings** (a System Settings–style screen: categories and a search field on the
  left, grouped lists with switches, segmented controls and swatches on the right;
  every change applies at once; `/` or Ctrl/⌘+F searches, narrow screens push a
  category in): General (open at launch, export / import your preferences),
  Appearance (theme, palettes, seasonal themes, accent incl. a custom colour,
  zoom, display size, base font size, font, corner roundness, motion,
  translucency), Sidebar & Panels, Week view, Work & Calendar, Notifications,
  Gadgets, AI, Privacy & Lock, Backup & Data, Keyboard and About. Each
  device-local category has "Reset this section to defaults" with an Undo.
- **Sidebar behaviour** (Settings → Sidebar & Panels; this device only): *Always
  shown* (default), *Show on hover* (the page takes the full width; move the pointer
  to the left edge, or Tab into it, to slide the sidebar in; Esc hides it, `[` pins
  it; touch screens get a button) or *Icons only* (a 56 px rail with tooltips and
  count badges). The right dock has the same choice plus Hidden. Show, hide and
  reorder the sidebar items there too; hidden items stay reachable from ⌘K and
  the `g` shortcuts.
- **Reminders** (Settings → Notifications, off by default): a nudge before meetings
  you attend, when a timebox starts, and what is due today at the start of your
  workday — desktop notifications while the app is open.
- **Checklists** (Task board → Checklists, or Ctrl/⌘ K `checklist release`): reusable
  lists of steps in quick-capture syntax (`~30m !1 #tag`); apply one for today,
  tomorrow or the backlog to get a task with a subtask per step. Starters:
  release, 1:1 prep, onboarding, weekly shutdown.
- **Ctrl/⌘ K does things**: `done Write ADR`, `move review to monday`,
  `timebox ADR 14:00 tomorrow`, `note Retro ideas`, `board Q1 plan`,
  `call Priya 20m`, `add Book flights @fri` — the action is shown before you
  press Enter; tasks are matched by name.
- **Habits** (opt-in dock gadget — Settings → Gadgets): daily, weekday or
  weekly habits with a tick for today, a kind streak (today still open never
  breaks it) and the last seven days at a glance.
- **Timeboxing** (Today → Timeline): your working hours as a strip with meetings,
  timeboxed tasks and the free time between. Drag a task onto it, click a free
  slot to place one, or set a start time in the task. **Fill my free time**
  proposes start times — top priorities first, never splitting a task, never
  in the past — and saves nothing until you apply. Moving a task to another day
  drops its time; a repeating task keeps it.
- **Task board** (`g a`): every task by state — Backlog, Planned, In progress,
  Blocked, Completed (last 7 / 30 days / all) — with drag and drop, filter and
  project selector.
- **Any duration**: click the time on a card for presets or type `50`,
  `1h20`, `1.5h`; quick add takes `Write spec ~50m`. Tasks without an
  estimate count as a default you choose (Settings → Work & Calendar).
- **Upcoming**: the next seven days with per-day load.
- **Week**: seven-day board with load vs. capacity and meetings per day,
  weekly objectives (with an optional emoji), sprint backlog to drag from, and a guided weekly review.
- **Sprint**: goal, committed and stretch work, burndown, scope changes,
  completion with roll-over and a sprint review.
- **People** (`g e`): a page per person — time together (30/90 days), last and
  next meeting, your meetings and calls with them (and what you noted), open
  follow-ups (tasks that name them), notes that mention or `[[link]]` them, a
  role and talking points for next time. **Log call** is prefilled.
- **With somebody**: hand a task to a person ("With…" on its card, or `with:Sam` in quick
  capture). It stays your task; their page shows what they have and since when, and Backlog and
  board can show only those.
- **Prepare** for a one-to-one or a team meeting (on a meeting, a person, or in `Ctrl/⌘+K`):
  one sheet with last time, what is open, what happened since and what you want to say, each line
  with its source. **Put into the note** writes the lines you keep into the meeting's note; it
  only ever adds, with Undo.
- **Reviews → Dialogues** prepares a performance review or development dialogue: the period's
  goals, finished work, skills, feedback and handovers with their sources; you choose the few
  things to bring, write what they changed, and **Make the page**: one note to copy or print.
- **Meetings & time**: import your Outlook calendar (read-only `.ics`), skip a
  recurring meeting with one click, **add your own meetings** (once, or
  daily / weekdays / weekly on chosen days / monthly, any duration), log calls (`call: Priya / ADR review ~30m
  #retrieval`), rate whether meetings were worth it, and see meeting vs. focus
  hours, time per person and per topic. Capacity is computed automatically from
  your working hours (default 08:00–17:00; the time zone is a setting) minus meetings.
- **Tasks**: priority, estimate vs actual, due date, project/area, tags,
  subtasks, dependencies (completion blocked until they're done), and
  **repeats** (every day / weekday / week on chosen days / N weeks / month):
  completing one creates the next. Quick capture: `Water plants every mon`.
- **Roadmap** (`g h`): an initiative → epic → story → task outline above the week, with progress rolled up from the work
  below, inline add, drag and keyboard re-filing with Undo, and a breadcrumb and an "Epic › Story" chip on tasks.
- **A page for each project**: your next step in one line, where you left off, what is in progress, blocked and next, and
  its notes and boards. A project is ongoing or has an end. Ctrl+K opens one by name, `,` and `.` go to the previous and
  next, and **Side by side** shows all of them in columns.
- **Backlog** and **Projects & Areas** views (projects can carry an emoji). Deleting a task is undoable:
  it stays in *Recently deleted* (bottom of Backlog) until you empty the trash. Nothing is
  ever removed by itself.
- **Notes**: a rich-text editor (headings, lists, checklists, tables, code)
  that stores plain Markdown, with autosave and version history (restore is
  non-destructive), kinds incl. journal, meeting, technical, learning,
  career evidence and an **ideas inbox**; links between notes, tasks and projects.
  **Linked notes, Obsidian-style:** type `[[` to link a note (autocomplete; also
  `[[Note|label]]` and `[[Note#Heading]]`); click a link to open it — or create
  it if it does not exist yet. Under each note: **backlinks** with context,
  **unlinked mentions** you can link in one click, outgoing links, the outline
  and a local graph. Renaming a note updates every `[[link]]` to it (as new,
  undoable versions). **Graph** shows all notes and links. **Templates**: set a
  note's kind to Template and use `{{date}}`, `{{weekday}}`, `{{title}}`; blanks
  of your own such as `{{who}}` are asked for before the note is made.
  **Organised notes:** every note has one home (Inbox, a project, a folder,
  Library, Archive; the names are yours to change). Folders nest four levels
  deep: **New folder** takes `Work / Release / Checks` in one go, the **+** on a
  folder adds a note or a folder inside it, and an open folder shows its path,
  its folders and its notes. Drag notes, select several, or use *Move to…*; drag, merge and convert whole folders to
  reshape them over time, with Undo; saved views show a week, a person, or notes
  not opened for 6 months.
  **Properties and tables:** give notes a status, an owner, a date or other
  values of your own, shown under the title. Show a folder, project or view as a
  table: choose columns, sort, group, filter, change values in place and add a
  note in a group. Every change can be undone. A locked note's values are
  encrypted with it.
  **Markdown vault:** export every note as an Obsidian-compatible zip (a folder
  per home, one `.md` per note, front matter, `[[links]]` intact), or import a vault / `.md`
  files — identical notes are skipped. **Boards in notes:** `[[board:Name]]`
  shows a live preview of that board under the note. **Tags:** add tags under
  a note's title (`parent/child` nests them); the tag list beside the notes
  shows every tag with its count (a parent counts its nested tags) — click to
  filter. **Star** a note to keep it at the top of the list (and under
  Starred). **Side by side:** Ctrl/Cmd+click (or Shift+click) a note in the
  list, use **Open beside** in the toolbar, or Ctrl/Cmd+click a `[[link]]` to
  open a second note next to the current one; links clicked in that pane open
  there. Swap or close either pane; the pair is remembered. **Diagrams and
  maths**: a ` ```mermaid ` code block shows its diagram below it, and
  `$inline$` / `$$display$$` LaTeX renders in place (click it to edit the
  source; "$5 and $10" stays text). Both are drawn on this computer (Mermaid
  and KaTeX, loaded only when a note uses them) and saved exactly as Obsidian
  writes them. **Embeds:**
  `![[Note]]` or `![[Note#Heading]]` shows that note (or just that section)
  live under the note — click it to open it. **Callouts:** a quote starting
  with `[!note]`, `[!tip]`, `[!warning]` (also info, success, question,
  danger, important, example) shows as a coloured box, as in Obsidian.
  **`/` menu:** type `/` at the start of a word to insert a heading, list,
  checklist, callout, table, code block, divider, link, embed, board, today's
  date or the time (type to filter, Enter to pick).
  **Improve** rewrites the selection or the whole note with your local model
  (clearer, shorter, structured, grammar, professional) — you review a diff,
  and accepting keeps the previous text in History.
- **Quick capture** from anywhere (`c`) — plain language works too: press
  **Understand** (⌘/Ctrl+I) and your local AI turns it into the line below,
  which you check before saving. Meetings too:
  `meeting: Sprint planning @mon @10:00 ~1h30 every 2 weeks with Ana, Ben #planning`
  `Review PR #code !2 ~1h30m @tomorrow due:fri +ml-platform` · `idea: …` · `note: …`
  (`+project` files a meeting or call too; `with:Sam` or `with:Sam_Miller` says who has a task).
- **A page for each project**: the next step in your words, where you left off, what is in progress and blocked, its
  notes, boards, meetings and people, and **activity by week** to copy into a review.
- **Command menu** (`Ctrl/⌘+K`) with full-text search, navigation and theme
  switching; `g t` / `g b` / `g n` navigation; `?` shows all shortcuts.
- **Prompt Book** (`g k`): a book for the prompts you give AI assistants —
  chapters and sections nested freely, diary-style pages you flip with ← →,
  `{{variables}}` filled in when you **Copy for Copilot**, every version kept,
  and **Improve with AI** using your *local* model with a side-by-side diff.
  The suggestion streams in as the model writes (Stop any time); **Explain the
  changes** lists what changed, keeping only notes grounded in the two texts.
  The original is never overwritten. **Run a prompt on a note** (Improve menu,
  `Ctrl/⌘+K` or `/`): blanks are asked for, your local model answers, and you
  decide what goes into the note ([how](docs/specs/prompt-on-note.md)).
- **Local AI settings** (Settings → AI): point the app at any
  OpenAI-compatible server on your machine — llama.cpp (`http://127.0.0.1:8080/v1`),
  vLLM, Ollama, LM Studio. Model is optional (the served model is detected),
  optional API key (kept in memory only, or read from an environment variable),
  reasoning effort, temperature, output and context limits, timeout.
  **Test connection** checks `/models` and a tiny chat; **Apply** takes effect
  immediately, no restart.
- **Knowledge** (`g d`): drop PDFs, Word (.docx), text or Markdown — reviews, level
  frameworks, feedback. Originals stay untouched in your data folder; text is
  indexed per page so every search hit cites its page and section. Scanned PDFs
  are read by your **local AI model** when it understands images — nothing to
  install (llama.cpp: start a vision model with `--mmproj`, e.g. Qwen2.5-VL or
  Gemma 3). Tesseract is used instead if it happens to be installed. OCR text is
  labelled so you check quotes against the original. Optionally
  **extract facts** with your local model: each fact must quote its source
  verbatim or it is dropped, and nothing counts until you accept it.
- **Speaking instead of typing** (off at first): a microphone button in notes, the Scratchpad
  and quick capture, or hold `Ctrl+Shift+Space`. One click sets it up (**Settings → Notes →
  Speaking → Set up voice**, about 500 MB once, or `ppos voice install`); German and English are
  recognised by themselves, **My words** helps with names and terms, and everything runs on your
  computer. The sound is not saved and goes nowhere else. whisper.cpp works as before. Details:
  [docs/speaking.md](docs/speaking.md).
- **Boards** (`g o`), Miro-style whiteboards: an infinite canvas with sticky
  notes, text, shapes (rectangle, ellipse, diamond), frames that carry their
  contents, and arrows that stay attached (with labels). Live **cards** show
  your real tasks and notes (double-click to open). **Turn into…** makes tasks, a
  note or a project from what is selected, with a preview and an undo; **Ideas** lets
  your local model group, name and suggest. Colours, text sizes, multi-select (Shift or drag a box),
  resize, duplicate (Ctrl+D), copy/paste, undo/redo, snap to grid, Ctrl+scroll
  to zoom, Space+drag to pan, fit to content. Templates:
  retrospective, SWOT, weekly planning, mind map. Images, cards, kanban columns
  and a note as a mind map are under **Insert** in the tool bar. Freehand **pen** (P) and
  **images** (button, paste or drop — stored locally). Board text shows up in
  Ctrl/⌘ K search. Keys: V select, H pan, S sticky, T text, R shape, F frame, L arrow,
  P pen. **Arrange**: with several items selected, align edges or centres,
  distribute with equal gaps, or tidy them into a grid. **Pin in place** keeps
  an item from being moved, resized or deleted by accident. **Paste text** (a list from an email, a doc or Miro) and each line
  becomes a sticky. **Find** (Ctrl+F) jumps between items whose text (or live
  card title) matches; a **minimap** shows where you are (click or drag it to
  move). **Present** turns each frame into a slide, in reading order (← → or
  click to move, Esc to stop; boards without frames show as one slide).
  **Export** as PNG, SVG, or PDF with one page per frame (through the print
  dialog's "Save as PDF"); images are included.
  **Import from Miro** (Boards → Import from Miro): a Miro **CSV** export of
  stickies or cards (one sticky per row, tags kept), or Miro **board JSON**
  (its REST API item format: stickies, text, shapes, frames, cards and arrows
  keep their positions and colours). Miro's **.rtb backup** is a private
  format that only Miro can restore; it is imported only if it contains
  readable board JSON. Otherwise the app tells you to export CSV from Miro.
  Images and embeds are counted as skipped. Real-time collaboration is not
  included: boards stay on this machine.
  **Comments**: select an item → **Add comment** for your own review notes; the
  pin follows the item, can be resolved or reopened, and **Comments** lists
  them (click one to jump there). Comments are encrypted on a locked board and
  left out of exports and presentations. **Vote** runs a dot-vote for a
  workshop: click items to add dots (Alt+click removes), see **Results**, or
  clear them; every change can be undone. **Mind map**: join items with arrows,
  select the central one → **Mind map layout** and the tree is laid out (both
  sides once it has four branches); with a sticky selected, **Tab** adds a
  child and **Enter** a sibling, laid out as you go. **Kanban**: **Insert
  kanban** adds To do / Doing / Done columns (in free space); cards dropped into
  a column stack neatly, each column shows its count, and **+ Column** adds one.
  **Tables** (B): click to insert, double-click a cell to edit, Tab / Enter to
  move (Tab on the last cell adds a row), add or remove rows and columns,
  header row on or off; pasting cells from Excel / Sheets or a Markdown table
  onto the board makes a table. Cell text is encrypted on a locked board.
- **Lock** (Settings → Privacy & Lock, or **Lock** in a note or board): protect private
  notes and boards with a password. Their content (a note's text and its whole
  history, a board's text) is **encrypted** on this computer and left out of
  search, links, the AI and exports; titles stay visible. Once unlocked it
  stays open while you use it and locks again after a few idle minutes (you
  choose 1–60), on **Lock now** (sidebar or Ctrl/⌘ K) and when the app stops. A
  **recovery key** is shown once when you set the password: without the
  password or that key, locked content cannot be opened by anyone, including
  this app. Their pictures are encrypted too, unless something unlocked uses them.
- **Workflows** (`g f`): multi-step helpers that propose a checklist you
  approve — **Plan my week** (fits overdue, due and sprint work into each
  day's free capacity, never after a due date; objectives from your goals),
  **Prepare my weekly review** (moves unfinished work to Monday; wins from what
  you finished, plus a cited AI draft if Local AI is on) and **Build a
  promotion evidence pack** (links the best accepted evidence per expectation,
  turns gaps into tasks, writes the pack as a note with quotes). Every action
  says why; nothing changes until you apply; runs are kept for audit.
  Optionally have *Plan my week* or the weekly review **prepared on a
  schedule** (e.g. Mondays 08:30) — a message says it is ready to review.
- **Career** (`g c`): your level framework (L4, L5, …) from accepted
  expectations, with the accepted achievements and strengths you link as
  evidence. Suggestions show the words they share — or, with an embedding model
  set, evidence *similar in meaning* (“coached Ana” for “mentors engineers”);
  you confirm every link.
  Coverage per level is a hypothesis to guide what to collect next, never a
  promotion verdict. Gaps turn into tasks with one click. No AI needed: add
  evidence in your own words (saved as a note in Knowledge, labelled “Your note”).
- **Goals** (`g g`): year → quarter → month goals with progress from linked
  tasks, a number you track or your own estimate, and a pace hint; link them to
  career expectations and skills.
- **Skills** (`g l`): rate yourself 1–5 with history and trend, set targets,
  link evidence from your reviews, turn gaps into goals.
- **Reviews** (`g v`): monthly, bi-monthly, quarterly and annual reviews.
  Numbers come from your own tasks, meetings, sprints, goals, skills, evidence
  and daily/weekly reviews; you write highlights, challenges, learnings and
  next focus — or ask your local AI for a draft whose every bullet must cite
  your records (unsupported bullets are dropped and shown). Finalize to freeze.
- **Insights** (`g i`): 8 / 12 / 26-week trends of tasks done, meetings vs
  focus time, planned work done and estimate accuracy, plus work by project
  and meeting time by topic — all from your own records, with a table view.
- **Assistant** (`g j`): ask about your own notes, documents, tasks and
  prompts — answers cite numbered sources you can open, and uncited answers
  are flagged. Search by meaning when you set an embedding model; **Plan my
  day** proposes three priorities that only apply when you approve.
- **Scales to your monitor**: comfortable text on 24″ and 32″ screens
  (Display size: Auto / S / M / L / XL), optional celebration moments.
- **Export everything** (Settings → Backup & Data): one zip readable without the app, with notes, board pictures and PDF,
  tables for Excel and a page listing it all; locked things only when asked. Notes, weeks and reviews have **Print** (save as PDF).
- **CLI**: `ppos serve | status | stop | migrate | backup [--encrypt] | restore | export | import | demo | doctor | token`, and `ppos --version`.

### Moving from another tool

Bring tasks, projects, people, notes and meetings over from Todoist, Trello, Notion, Jira,
Microsoft To Do / Planner, spreadsheets, Markdown checklists, OneNote / Evernote or your own app:
a coding agent (or your local model) converts the old data into one JSON format, `ppos import FILE…`
checks it (a dry run that changes nothing), and `ppos import FILE… --apply` brings it in after a
backup, never touching what you have and never importing twice. See
[docs/importing.md](docs/importing.md) and [prompts/14_migration](prompts/14_migration/README.md).

### Importing your Outlook calendar

Outlook for Windows: *File → Save Calendar → More Options* (pick a date range),
then on **Meetings & time** choose *Import calendar* (or drop the file).
Outlook on the web: *Settings → Calendar → Shared calendars → Publish a
calendar* and download the ICS link. Import is read-only; re-import any time —
your attendance choices and ratings are kept.

## Quick start

Requirements: **Python ≥ 3.10 only.** No Node.js, Docker or other tools on
your laptop.

1. Download the ready-made bundle `personal-os-<version>.zip` from the
   repository's **Releases** page (check it against `SHA256SUMS` on the same page)
   and unzip it. It contains the app with the web UI already built — no Node.js
   needed. (Release builds are made by `.github/workflows/release.yml` when a
   `v*` tag is pushed; builds from other branches are CI artifacts that expire
   after 30 days.)
2. Install and start:

```bash
# macOS / Linux
python3 scripts/install.py          # add --demo for a sample workspace
.venv/bin/ppos serve
```

```powershell
# Windows
py scripts\install.py              # add --demo for a sample workspace
.venv\Scripts\ppos serve
```

**From a git checkout on macOS / Linux**, the scripts in [`commands/`](commands/README.md) do every
step for you: `commands/serve.sh` installs what is missing, rebuilds the web app when the source
changed, upgrades the database (after a backup) and starts the app. Run
`commands/install-shell.sh --data-dir ~/PersonalProductivityData` once and from then on typing
`ppos` in a new terminal does all of that; `ppos update` pulls the latest version (stop the app first). You can also do
it inside the app: **Settings → About → Updates** looks for a new version when you press the button, then
updates, restarts and reloads ([details](commands/README.md#updating-from-the-app)).

`ppos serve` opens your browser by itself, already signed in through a **one-time pairing
link** (see [Security](#security)); you do nothing. Then choose "Install Personal OS" from Chrome/Edge's address bar to get it as
an app window. The installer creates `.venv`, installs the pinned,
hash-checked Python dependencies, sets your data folder
(`~/PersonalProductivityData`, saved in `.env`) and runs `ppos doctor`. The
service worker caches only the app shell — never your data.

From a plain Git checkout the web UI is not built yet; the installer then
builds it with Node.js 20+ if present, or tells you to use the bundle.
(`bash scripts/install.sh` still works and calls the same installer.)
To make a bundle yourself: `npm run build` in `apps/web`, then
`python scripts/package.py` (only Git-tracked files plus the built UI go in).

For development:

```bash
make setup          # venv + Python/Node deps + git hooks
make build          # build the web UI
make api            # http://127.0.0.1:8765
```

Development with hot reload: `make api` in one terminal, `make web` in another
(http://127.0.0.1:5173, proxies `/api` and forwards the token). The Vite port is a foreign
origin for the server unless `PPOS_DEV=true` is set; the proxy needs no setting.

Configuration is via environment variables or a git-ignored `.env`; see
[.env.example](.env.example). The `.env` is read from the **install folder** (where
`scripts/install.py` writes it) and from `~/.config/ppos/.env` (Windows:
`%APPDATA%\PersonalOS\.env`) — never from the folder you happen to be in — and
`PPOS_ENV_FILE` can name another file. `ppos serve` and `ppos backup` print the data
folder they use, and warn if it is empty while another one has data. The most important
setting:

```bash
export PPOS_LOCAL_DATA_DIR=~/PersonalProductivityData
```

Docker (loopback-only, data bind-mounted from the host):

```bash
PPOS_LOCAL_DATA_DIR=~/PersonalProductivityData docker compose -f deploy/docker-compose.yml up -d --build
# the container listens on every interface inside, so each browser must be paired once:
docker compose -f deploy/docker-compose.yml exec app ppos pair --base-url http://127.0.0.1:8765
# open the printed link in your browser; `ppos pair --reset` signs all browsers out again
```

The container reports its health on `/healthz` (no credentials, no details), so
`docker ps` shows "healthy" when it runs.

### Upgrading (Docker)

The data stays in the bind-mounted folder, so rebuilding the image never touches it. The image
runs with `PPOS_AUTO_MIGRATE=false`: a new image that needs a schema change **refuses to start**
("pending migration") until you migrate. In this order:

```bash
docker compose -f deploy/docker-compose.yml exec app ppos backup            # 1. back up with the OLD image
git pull                                                                     # 2. new code (or unzip the new bundle)
docker compose -f deploy/docker-compose.yml build                           # 3. build the new image
docker compose -f deploy/docker-compose.yml run --rm app ppos migrate up    # 4. backs up again, then migrates
docker compose -f deploy/docker-compose.yml up -d                           # 5. start it
```

Paired browsers stay paired (their keys are in the data folder). If a start fails with "pending
migration", run step 4. Roll back by restoring the backup from step 1 with the old image.

## Security

- The app listens on `127.0.0.1` only. Every API call (and `/docs`) needs either the
  per-install token (scripts; created on first start in `PPOS_LOCAL_DATA_DIR/config/api_token`,
  mode 0600) or the cookie of a **paired browser**.
- **Browsers are paired, by default.** Other people who use the same computer (another OS
  account) can reach the port but get nothing, because a browser only gets in through a
  one-time link. You do not have to do this by hand: `ppos serve` creates a link and opens
  your browser with it. Each link works **once** and for **ten minutes**; the browser then
  stays signed in for about a year. For a second browser or device run `ppos pair` (it prints
  a new link; behind Docker: `docker compose -f deploy/docker-compose.yml exec app ppos pair
  --base-url http://127.0.0.1:8765`). `ppos pair --list` shows the paired browsers (name one with `ppos pair --label "work laptop"`),
  `ppos pair --revoke <id>` signs one out and `ppos pair --reset` signs everybody out and
  cancels unused links (a lost phone, a shared screen). The links are not written to the
  access log.
- **A second secret per browser (bind secret).** Browsers send cookies to *every* port of
  `127.0.0.1`, so a server run by another program or another user on a different port could
  capture your device cookie and replay it. Pairing therefore also gives the page a
  per-browser **bind secret**, delivered in the `#fragment` of the pairing redirect (a
  fragment is never sent to any server), stored in the page's own `localStorage` (isolated per
  origin, port included) and sent with every API call as `X-PPOS-Bind`. A cookie without it
  gets `401 bind_required`. Pictures and downloads, which cannot send a header, use
  short-lived (5 minute) signed addresses. Scripts keep using the API token in the
  `Authorization` header. `ppos pair --revoke` and `--reset` remove the secret with the
  browser; it is never included in a backup.
- **Upgrading from a version without bind secrets:** a browser that is already paired opens
  to a one-time **Confirm this browser** screen. The server accepts it only from the app's
  own page (the request's `Origin` must equal the server's own origin) and only once per
  browser; later, a new secret needs a new link from `ppos pair` (opening it in the same
  browser keeps its device and issues a new secret). Trade-off: a program that can forge
  an `Origin` header and already holds your old cookie could confirm first; if you suspect
  that, run `ppos pair --reset` and pair again.
- `ppos serve --host 0.0.0.0` (or Docker) also prints one link per network address of the
  computer. There is no TLS, so use a network you trust; plain IP addresses are accepted, a
  host *name* must be listed in `PPOS_ALLOWED_HOSTS`.
- `PPOS_REQUIRE_PAIRING=false` is an explicit **opt-out** that exists for automated tests and
  throw-away setups (the end-to-end tests set it in `scripts/e2e-server.sh`): the page is then
  handed the API token as a cookie, but only to a loopback peer that also names a loopback
  address (`127.0.0.1`, `localhost`, `[::1]`) in its `Host` header, so a local reverse proxy
  that forwards remote clients never gets it. Do not use it on a computer other people can log in to.
- Requests naming an unknown host (DNS rebinding) are refused (421), state-changing
  requests from another origin are refused (403) — the origin must be this server's own
  scheme, host **and port**, so another local web page or dev server on a different port is
  a foreign site — and every page carries a strict Content-Security-Policy.
- Scripts: `curl -H "Authorization: Bearer $(ppos token)" http://127.0.0.1:8765/api/tasks`.
  With pairing on, the token works only in this header; a `ppos_token` cookie is ignored.
- Dev server (`npm run dev`) forwards the token automatically.
- **Behind a reverse proxy** (nginx, Caddy, Tailscale serve): the proxy must forward the
  original `Host` header, and that name must be listed in `PPOS_ALLOWED_HOSTS`. nginx's default
  `proxy_pass` sets `Host` to the upstream (`127.0.0.1:8765`), which makes every save fail with
  "cross-site request refused" while reading still works, because the browser's `Origin`
  (`https://box.example`) no longer matches. Use
  `proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto $scheme;` (Caddy
  `reverse_proxy` already does this) and `PPOS_ALLOWED_HOSTS='["box.example"]'`. When the proxy
  runs on this machine and sends `X-Forwarded-Proto: https`, the device cookie is marked
  `Secure`. Pair each browser with `ppos pair --base-url https://box.example`.
- A pairing link is shown only on a terminal; start the app from a service or with `--no-open`
  and use `ppos pair` when you need one.
- Report vulnerabilities as described in [SECURITY.md](SECURITY.md); design and
  residual risks are in [docs/threat-model.md](docs/threat-model.md).

## Ports: start, status and stop

The port given (`--port`, else `PPOS_PORT`, else 8765) is the **preferred** one. When another program
holds it, `ppos serve` takes the next free one above it, says so, and opens the browser there.
Paired browsers, the installed web app and text kept in the browser belong to one address, so
choose a preferred port that is usually free.

- Personal OS already running with the same data folder, on any port: no second copy is started.
  `ppos serve` says where it runs and opens the browser there. Another data folder counts as
  another program.
- `ppos status` shows whether it runs, its address, data folder and version (exit code 0 when it
  runs, 1 when not). `ppos stop` stops the one of this data folder, wherever it listens.
- The terminal of `ppos serve` shows only requests that failed. Every request is in
  `cache/log/requests.log` of the data folder (at most two files of 2 MB, in no backup): `ppos logs`
  opens it to scroll through, `ppos logs -f` follows it, `ppos serve --verbose` shows all as before.
- `ppos migrate up` and `down` are refused while it runs.

## Upgrading (bundle users)

Your data lives in `PPOS_LOCAL_DATA_DIR`, outside the app folder, so replacing the app never touches it.

1. `ppos backup` (or `ppos backup --encrypt`) with the **old** version still installed.
2. Unzip the new `personal-os-<version>.zip` next to the old folder.
3. Copy the old folder's `.env` into the new folder (it holds `PPOS_LOCAL_DATA_DIR`), or
   pass `--data-dir DIR` to the installer.
4. In the new folder run `python3 scripts/install.py` (Windows: `py scripts\install.py`).
5. Start it: `.venv/bin/ppos serve`. It backs up, upgrades the database and opens your browser,
   signed in. If the backup or the upgrade fails it does not start and the data stays as it was.
   (With `PPOS_NO_AUTO_MIGRATE=1` it refuses instead: run `.venv/bin/ppos migrate up` first.)
   Check the version in Settings or with
   `ppos --version`.

To roll back, stop the app, `ppos restore <backup> --force` with the old version
(the current data is moved aside, not deleted), and start the old folder.
Reload open browser tabs after an upgrade. See [CHANGELOG.md](CHANGELOG.md) for what changed.

## Dependencies

Python packages are pinned with hashes in `requirements.lock` (runtime) and
`requirements-dev.lock` (tests and tooling); Docker and CI install with
`pip install --require-hashes -r requirements.lock && pip install --no-deps -e .`.
Regenerate after changing `pyproject.toml`:
`uv pip compile pyproject.toml --python-version 3.10 --generate-hashes --universal -o requirements.lock`
(add `--extra dev -o requirements-dev.lock` for the dev lock). Web packages are
locked in `apps/web/package-lock.json` with exact versions. Mermaid and KaTeX
(diagrams and maths in notes) are loaded on demand from their own chunks, so
they do not slow down the app's start.

## Backups

```bash
ppos backup                     # verified archive in PPOS_LOCAL_DATA_DIR/backups
ppos restore <archive> --force  # current data is moved aside, never deleted
ppos export                     # everything as portable JSON
```

The same is in the app under **Settings → Backup & Data** (back up now, restore a backup,
daily automatic backups; automatic backups are on and keep the last 7).
**Copies in a second place**, on the same page, puts one encrypted copy a day on a USB disk, a network share or in
a synced folder (off until you pick a folder and a passphrase).
For an encrypted backup (`--encrypt`) the passphrase is asked on the terminal; in a script or
a service without a terminal pass `--passphrase-file <file>` (to `backup` and to `restore`) or
set `PPOS_BACKUP_PASSPHRASE`. Backups on the same disk do not protect against a disk failure: set
`PPOS_BACKUP_DIR` (for example a USB drive; not a synced folder, they are not encrypted) to keep them elsewhere, and
use `ppos backup --encrypt` for anything that leaves this computer.

Details: [docs/data-and-backups.md](docs/data-and-backups.md).

## Support and uninstall

- **Asking for help:** run `ppos doctor --report`. It writes a text file with versions, your
  operating system, settings (no secrets), the schema level and the number of rows per table.
  It never contains note, task or board text, and your home folder is shown as `~`. Read it,
  then attach it to your support request (see [SECURITY.md](SECURITY.md) for how to reach us).
- **Uninstall:** `ppos uninstall` lists what the installer added (the `.venv` and `.env` of
  this install); `ppos uninstall --yes` removes them. Your data folder is never removed:
  delete it yourself only if you no longer want your notes and tasks (make a `ppos backup`
  first). Then delete the program folder, and remove the installed app from your browser.
- **Moving the program folder:** the installer links the app to the folder it was installed
  from. After moving the folder, run `python3 scripts/install.py` again there; your data and
  settings are not affected.

## Development

```bash
make check      # ruff, mypy --strict, pytest, tsc, vitest, repo safety guard
make e2e        # Playwright end-to-end tests against a throwaway demo workspace
```

UI stack: React 18 + TypeScript + Vite, TanStack Query, dnd-kit, cmdk, TipTap,
Framer Motion, Lucide, Sonner. Design rules: [docs/design-system.md](docs/design-system.md).

| Path | Contents |
|---|---|
| `apps/api` | FastAPI presentation layer |
| `apps/web` | React + TypeScript UI |
| `packages/ppos/domain` | entities and rules (no I/O) |
| `packages/ppos/application` | use cases and ports |
| `packages/ppos/infrastructure` | SQLite, FTS5, migrations, backup, config |
| `packages/ppos/ai`, `analytics` | local-AI provider layer and insights |
| `migrations/` | versioned `up`/`down` SQL |
| `prompts/`, `schemas/` | AI prompt library contract |
| `scripts/` | repo safety guard, git hook installer |
| `docs/` | architecture, ADRs, threat model, roadmap |

Conventions for contributors are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Documentation

- [Backlog — every feature request and its status](docs/backlog.md)

- [Architecture](docs/architecture.md)
- [Design system](docs/design-system.md)
- [Decisions (ADRs)](docs/adr/)
- [Threat model](docs/threat-model.md)
- [Board saving: merge, outbox, deletes](docs/specs/board-sync.md)
- [Boards: found by the Assistant, turned into work](docs/specs/board-outcomes.md)
- [Licensing review notes](docs/licensing.md)
- [Data, backups and upgrades](docs/data-and-backups.md)
- [Moving from another tool (import)](docs/importing.md)
- [Roadmap, open questions, technical debt](docs/roadmap.md)
- [Changelog](CHANGELOG.md) · [Security policy](SECURITY.md) · [Third-party notices](THIRD-PARTY-NOTICES.md)
