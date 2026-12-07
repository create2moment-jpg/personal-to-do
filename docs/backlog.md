# Backlog

**The single source of truth for feature requests.** Every request from the
product owner gets an ID here the moment it is made, and is never deleted —
only its status changes. Detailed specs live in `docs/specs/`, delivery notes
in `docs/roadmap.md`.

IDs: `R-` = request from the owner, `B-` = follow-up item spun off a request.

Status: `idea` → `planned` → `in progress` → `done` (or `deferred` / `declined`
with a reason).

| ID | Request (owner's words, condensed) | Requested | Status | Where |
|---|---|---|---|---|
| R-001 | Build the Personal Productivity & AI OS from the v2 brief (Phases 0–10) | 2026-11-24 | in progress | [roadmap](roadmap.md) |
| R-002 | Premium, showcase-quality look and feel; most advanced tools | 2026-11-24 | done (Phase 1.5) | [design-system](design-system.md) |
| R-003 | Track meeting time; productive-hours overview | 2026-11-24 | done (Phase 3) | [spec](specs/meetings-and-time.md) |
| R-004 | Outlook calendar: read-only import, overview of recurring meetings | 2026-11-24 | done (ICS import) · live sync deferred | [spec](specs/meetings-and-time.md) |
| R-005 | Disable calendar blocks I don't attend | 2026-11-24 | done (per occurrence + per series) | Meetings & time |
| R-006 | Add calls manually: person, purpose, time; time per person/topic; self-evaluate value | 2026-11-24 | done | Meetings & time |
| R-007 | More dark themes (I like dark) | 2026-11-24 | done (5 palettes) | Settings → Appearance |
| R-008 | Time zone changeable, default Central European | 2026-11-24 | done | Settings → Work & time |
| R-009 | Working hours flexible, aim 08:00–17:00 | 2026-11-24 | done | Settings → Work & time |
| R-010 | Plan and build Phases 2 (Week & Sprint) and 3 | 2026-11-24 | done | [plan](plans/phase-2-3.md) |
| R-011 | Layout adapts to 24″ and 32″ monitors like standard apps (font size) — *requirement* | 2026-11-24 | done | Settings → Appearance → Display size |
| R-012 | Prompt Book: book-like tool storing prompts/notes for AI, diary-style page turning, chapters/sections with multi-level hierarchy | 2026-11-24 | done | Prompt Book (`g k`) |
| R-013 | Improve prompts with local AI before sending to Copilot | 2026-11-24 | done (Ollama / OpenAI-compatible, local only; enable in `.env`) | Prompt Book → Improve with AI |
| R-014 | Some effects and emojis to make it more interesting — don't overdo it | 2026-11-24 | done (confetti for 3 big wins, emoji greetings/toasts, Settings toggle) | Settings → Celebrations |
| R-015 | Drag and drop of items from anywhere to anywhere | 2026-11-24 | done (boards, lists, sidebar, projects, Upcoming days, notes → Prompt Book; keyboard via task panel) | roadmap N4 |
| R-016 | Keep track of the backlog so feature requests are not lost | 2026-11-24 | done (this file) | — |
| R-017 | Configure the local LLM in the app (like Model Forensic): OpenAI-compatible endpoint e.g. `127.0.0.1:8080/v1`, model, key, reasoning effort, limits, Apply + Test connection | 2026-11-24 | done (presets, endpoint …/v1, auto-detected model, session or env-var key, reasoning effort, limits, Apply live, Test connection; local-only kept) | Settings → Local AI |
| R-018 | Task board across all work: Backlog, Planned, In progress, Completed (not only today) | 2026-11-25 | done (5 columns incl. Blocked, drag between states, filter, project, completed 7/30 days/all) | Task board (`g a`) |
| R-019 | Add meetings myself as separate items: one-off and recurring | 2026-11-25 | done (daily / weekdays / weekly on chosen days / monthly, every N, end on date or after N; edit changes the future only; end keeps history) | Meetings & time → New meeting |
| R-020 | Custom durations instead of a fixed 30 min | 2026-11-25 | done (time chip on every card with presets + free entry like 50 / 1h20 / 1.5h; `~50m` in quick add; any-minute meetings; default for unestimated tasks is a setting) | cards, task panel, Settings → Work & time |
| R-021 | Adding meetings manually (one-time or recurring) must be the obvious path, not hidden behind calendar import | 2026-11-27 | done (Add meeting on Today, Meetings header, Recurring tab, Meetings & calls tab, command menu; import is optional and collapsed) | Meetings & time, Today, ⌘K |
| R-022 | Add meetings from quick capture too | 2026-11-27 | done (`meeting:` / `mtg:` prefix: @day @HH:MM ~duration, repeats daily/weekdays/weekly/monthly/every N/every tue,thu, until/N times, with people, #topic; live preview) | Quick capture (`c`) |
| R-023 | No heavy tools on the laptop | 2026-11-27 | done — install needs Python only (CI bundle with the web UI prebuilt, cross-platform `scripts/install.py`, Windows too); scanned PDFs read by the local vision model with no installs (JPEG scans passed through, grey/RGB wrapped as PNG with the standard library; fax-style CCITT/JBIG2 scans still need Tesseract) | README → Quick start, Knowledge |
| R-024 | Phase 10: agentic workflows (defaults chosen: propose-only, on demand; Monday plan, Friday review prep, promotion evidence pack) | 2026-11-27 | done (ADR-0005; checklist of allow-listed actions, each explained from your records; apply what you keep; every run stored and audited; works with AI off) | Workflows (`g f`) |
| R-025 | Calendar, time, call log and other gadgets on every page | 2026-11-28 | done (gadget dock on all pages, slim strip / laptop drawer; clock, meetings + countdown, month calendar, up next, priorities, calls + recent calls, focus, Ask; Settings → Gadgets to show/hide/reorder). Also fixed: the dock was hidden on screens ≤ 1440 px (most laptops) | Every page, Settings → Gadgets |
| R-026 | Obsidian features in Notes | 2026-11-28 | done ([[wikilinks]] with autocomplete, aliases, headings; ghost links create notes; backlinks with context; unlinked mentions → link; rename updates links as versions; outline; local and global graph; templates; migration 0017) | Notes |
| R-028 | "Add whatever adds value; keep the backlog so it is not lost" | 2026-11-28 | done — B-028 and auto-apply declined by the owner; B-037 waits for the owner's test with their own model | this file |
| R-027 | Miro-style whiteboards | 2026-11-28 | done (infinite canvas: stickies, text, shapes, frames, attached arrows with labels, live task/note cards, sticky → task, multi-select, resize, undo/redo, copy/paste, snap, zoom/pan, SVG export, 4 templates; batched transactional saves, migration 0018) | Boards (`g o`) |
| R-030 | "Add a lock option to lock some stuff so it can only be used with a password" | 2026-11-28 | done — notes and boards; content encrypted (not just hidden), recovery key, auto-lock, Lock now; ADR-0006, migration 0024 | Settings → Lock; Lock button in a note / board |
| R-031 | "Do we have all the nice features from Miro and Obsidian?" | 2026-11-28 | answered — gaps listed as B-038…B-049 below for the owner to pick | this file |
| R-032 | "Implement the next set of features" / "What are the next features from our backlog — implement them" | 2026-12-06 | done — B-038, B-039, B-040, B-044, B-048, then B-041, B-046, B-047, then B-043, B-045, then B-042, B-049 | Notes, Boards |
| R-033 | "Plan with Opus and implement with Sonnet … would you try that" / "always plan and review with Opus and implement with Sonnet agents" | 2026-12-06 | in use — Opus writes each feature brief and reviews, tests and fixes; Sonnet agents implement (B-043, B-045, B-042, B-049) | process |
| R-034 | "Check the backlog and loop plan → implement → review → fix until we can deliver as a software supplier: no bugs, user friendly, all features enabled, productive" | 2026-12-06 | in progress — QA cycle 1 done: four Opus reviews found 123 issues (16 blockers); all blockers and majors fixed by Sonnet (see CHANGELOG 0.1.0 → Fixed); full e2e 110/110. Cycle 2: re-review found 4 blockers + ~30 majors (data safety in notes/boards, AI claim checking); fixed, e2e 135/135. Cycle 3: reviews found 8 blockers (text loss in multi-tab notes/boards) + 13 majors; fixed and proven with the reviewers' torture harnesses (0 losses); e2e 165/165. Cycle 4 done: Opus review (4 areas) → Sonnet fixes (planning; work/AI + crash-safe restore; notes raw-block preview + Prompt Book recovery; boards merge B1, delete revisions, CSRF dev origins, pairing) → integration; 191/191 e2e. Cycle 5 done: Opus re-review → Sonnet fixes (day rollover, ⌘K undo, routine roll-over; Docker/mount-point backups, delete confirms, assistant recency; raw-block paste/cut guard, recovery panel, server-numbered copies; board open-editor merge, drag-undo scope, delete keeps children, in-flight outbox, per-install device cookie) → 217 e2e. Cycle 6 done: Opus re-review → Sonnet fixes (routine repeat anchor (0035), single-PATCH ⌘K due, roll-over toast; safety backups never auto-pruned, lost+found-safe swap, checker; recovery copies kept until stored, Prompt Book trash (0036), raw-block focus; comment popover merge, deleted-elsewhere Restore/Discard persists, legacy cookie removed, CI actions pinned) → 242 e2e. Cycle 7 Opus re-review next. Open for owner: choose a licence (LICENSE file) | whole product |
| R-029 | "Do we have Miro features? Can we import a Miro backup too?" | 2026-11-28 | done — Miro CSV and board JSON import; .rtb is imported when it holds readable JSON, otherwise a clear "export CSV" message (it is Miro's private format); pasted text becomes stickies. Not included: real-time collaboration, comments, voting | Boards → Import from Miro |
| B-013 | Periodic reviews: monthly, bi-monthly, quarterly, annual — from own data, optional grounded AI draft | 2026-11-27 | done (numbers snapshot, your four sections, AI bullets must cite records and only use their numbers, finalize/reopen, copy as Markdown) | Reviews (`g v`) |
| B-014 | Insights: week-by-week trends from own records | 2026-11-27 | done (tasks per week, meetings vs focus, planned work done, estimate accuracy, work by project, meeting time by topic, table view) | Insights (`g i`) |
| B-015 | Assistant: ask questions answered from own records with citations; plan my day as an approvable proposal | 2026-11-27 | done (answers cite numbered sources, invalid/no citations flagged; plan ids not in your list dropped; nothing changes until you approve) | Assistant (`g j`) |
| B-016 | Hardening: local API token, Host/Origin checks, encrypted backups, locked dependencies, installer, installable app | 2026-11-27 | done (Phase 9) | README → Security, Quick start |
| B-017 | Repeating tasks that actually repeat (the RRULE field did nothing) | 2026-11-27 | done (repeat picker; completing creates the next occurrence; `every mon` in capture) | Task panel → Repeats, quick capture |
| B-018 | Full data export (only 9 of 38 tables were exported) | 2026-11-27 | done (tables discovered from the schema) | `ppos export` |
| B-019 | Undoable task deletes | 2026-11-27 | done (trash for 30 days, Undo in the message, Backlog → Recently deleted) | Task panel, Backlog |
| B-020 | AI drafts for the weekly review and sprint review | 2026-11-27 | done (same grounding as periodic reviews: cite records, unsupported bullets dropped; Use to insert) | Week → Review, Sprint → Complete |
| B-021 | Writing assistant in Notes | 2026-11-27 | done (Improve → clearer / shorter / structure / grammar / professional on the selection or whole note; diff review; accept saves a version; invented numbers flagged) | Notes → Improve |
| B-022 | AI capture: plain language → capture line | 2026-11-27 | done (Understand / ⌘I in quick capture; the deterministic parser previews it; Undo restores your words; nothing saved until Enter) | Quick capture |
| B-023 | Timeboxing on a day timeline (roadmap 3b) | 2026-11-27 | done (timeline of working hours, meetings, boxes and free slots; drag, click a slot, or a start time in the task; "Fill my free time" is a deterministic proposal you apply; migration 0014) | Today → Timeline |
| B-001 | Prompt Book: two-page spread view on very wide screens | 2026-11-24 | done (auto ≥ 1900 px, Spread/Single toggle) | Prompt Book |
| B-002 | Prompt Book: streaming AI output and "explain the changes" | 2026-11-24 | done (suggestion streams in as the model writes, with Stop; word counts from the diff; "Explain the changes" lists grounded notes — notes quoting words in neither version are dropped) | Prompt Book → Improve with AI |
| B-003 | Optional emoji on projects and weekly objectives | 2026-11-24 | done (emoji picker with common choices, any emoji, or None; shown on project cards, task project pills and the week review; migration 0015) | Projects, Week → objectives |
| B-005 | OCR for scanned PDFs (detected today as “Needs OCR”) — needs Tesseract on the machine | 2026-11-24 | done (Tesseract + Poppler used when installed, nothing bundled or sent anywhere; page numbers kept; OCR text labelled in the document; without the tools the document explains how to enable it; Re-index after installing) | Knowledge |
| B-006 | Word (.docx) import | 2026-11-24 | done (headings, lists, tables and page breaks kept; title from the file or its first heading; standard library only, size-capped, DOCTYPE refused; old .doc gets a clear message) | Knowledge → Add |
| B-007 | Extract facts (responsibilities, achievements, competencies) with provenance using the local model | 2026-11-24 | done (verbatim-quote grounding, accept/reject) | Knowledge → Facts from this document |
| B-009 | Career view: accepted facts mapped to framework levels and competencies | 2026-11-24 | done (levels from framework facts, user-confirmed evidence links, coverage as hypothesis, gap → task) | Career (`g c`) |
| B-010 | Career suggestions that understand synonyms (semantic matching) | 2026-11-24 | done (with an embedding model set, evidence similar in meaning is suggested for expectations and skills — kept only when it stands out from the rest of the pool; no model or a down server falls back to shared words; no model calls while the database is locked) | Career / Skills → Suggestions |
| B-011 | Goals hierarchy linked to career expectations; skills matrix | 2026-11-24 | done (year → quarter → month goals with computed progress and pace, linked to tasks, projects, expectations and skills; skills with rating history, targets, evidence, gap → goal) | Goals (`g g`), Skills (`g l`) |
| B-012 | Add career evidence by hand (statement + quote from a document, or your own note) so Career works without AI | 2026-11-24 | done (saved as a “My evidence note” in Knowledge, accepted and labelled “Your note”; linkable from Career and Skills) | Career / Skills → Link evidence |
| B-008 | Semantic (vector) search alongside keyword search | 2026-11-24 | done (local /v1/embeddings, stored on disk, fused with keyword search by reciprocal-rank fusion; optional) | Assistant (`g j`), Settings → Local AI |
| B-004 | Drag tasks onto projects, sprint and Upcoming days; notes into the Prompt Book | 2026-11-24 | done | sidebar Today / Backlog / Sprint / Prompt Book, project cards, Upcoming days |
| B-024 | Reminders: desktop notification before a meeting, when a timebox starts, for work due today (opt-in, app open) | 2026-11-28 | done (Settings → Reminders: 1–15 min before attended meetings, timebox starts, due-today summary at the start of the workday; desktop notification in the background, toast in front; each fires once; nothing sent after a long sleep) | Settings → Reminders |
| B-025 | Command bar that *does* things: "move X to tomorrow", "start focus 50", "log call with Priya 20m" | 2026-11-28 | done (⌘K: done …, move … to today/tomorrow/mon/next week/date, timebox … 14:00 [day], note …, board …, call …, add …; one previewed action, capture-style lines confirmed in quick capture; "start focus" not included) | ⌘K |
| B-026 | Reusable checklists / task templates (release checklist, 1:1 prep, onboarding) | 2026-11-28 | done (named lists in quick-capture syntax; apply for today, tomorrow or backlog → parent task + subtasks; 4 starters; Task board, ⌘K "checklist …"; migration 0021) | Task board → Checklists, ⌘K |
| B-027 | People view: each person with shared meetings, calls, notes that mention them, open follow-ups, 1:1 talking points | 2026-11-28 | done (time together 30/90 days, last/next meeting, value rating, meetings and calls with notes, follow-ups = open tasks naming them, notes that mention or [[link]] them, role and talking points, Prep 1:1 note, Log call prefilled; migration 0020) | People (`g e`) |
| B-028 | Phone-friendly quick capture on the home network (token-protected) | 2026-11-28 | declined (owner, 2026-11-28: "would mostly use it for office" — the app stays on this laptop only) | — |
| B-029 | Weekly digest note generated on Friday from records (AI optional, cited) | 2026-11-28 | covered — Workflows → "Prepare my weekly review" does this (wins from finished work, cited AI draft, unfinished work moved); a separate digest would duplicate it | Workflows |
| B-030 | Habits and streaks (opt-in, low-key, shown in the dock) | 2026-11-28 | done (Habits gadget, off until turned on in Settings → Gadgets; daily / weekdays / weekly; kind streaks — today still open does not break one; last 7 days; 30-day rate; stop tracking keeps history; migration 0022) | Dock → Habits |
| B-031 | Markdown vault export / import, Obsidian-compatible (one .md file per note, front matter, [[links]] kept) | 2026-11-28 | done (export: folder per kind, YAML front matter, links unescaped; import: vault .zip or .md, kind from front matter or folder, tags, identical notes skipped, .obsidian ignored, size-capped, nothing written to disk) | Notes → vault menu |
| B-032 | Boards: freehand pen | 2026-11-28 | done (P tool, 5 ink colours, strokes scale with resize; migration 0019) | Boards |
| B-033 | Boards: images (paste / drop, stored locally) | 2026-11-28 | done (button, paste or drop; PNG/JPEG/GIF/WebP checked from the bytes, ≤ 10 MB, content-addressed in the data folder (included in backups), served sandboxed) | Boards |
| B-034 | Embed a board inside a note | 2026-11-28 | done ([[board:Title]] in a note shows a live preview under the text and opens the board; boards appear in [[ autocomplete; "Link for a note" on each board; board links stay out of the note graph) | Notes, Boards |
| B-035 | Board text (stickies, shapes, frames) found by global search | 2026-11-28 | done (one search entry per board, kept current on every save; ⌘K opens the board) | ⌘K |
| B-036 | Workflows on a schedule / low-risk auto-apply | 2026-11-28 | schedule done, propose-only (prepared on a chosen day/time while the app is open; you review and apply). Auto-apply declined (owner, 2026-11-28: "don't like that direction") | Workflows → card schedule |
| B-038 | Obsidian: embed a note inside another (`![[Note]]`, live) | 2026-11-28 | done (live, read-only, `#Heading` shows one section; locked notes stay hidden; exported to Obsidian as `![[…]]`) | Notes |
| B-039 | Obsidian: callouts (`> [!note]`, tip, warning) | 2026-11-28 | done (10 kinds styled; saved and exported as Obsidian syntax) | Notes |
| B-040 | Obsidian: `/` command menu in the editor (insert heading, table, checklist, link, template) | 2026-11-28 | done (18 commands incl. callouts, table, embed, board, date/time; templates still come from the Template note kind) | Notes |
| B-041 | Obsidian: tag browser (all tags with counts, click to filter) and pinned / starred notes | 2026-11-28 | done (tag editor in each note, tag list with counts and nested tags, Starred filter; starring adds no version) | Notes |
| B-042 | Obsidian: diagrams (Mermaid) and maths in notes, rendered locally | 2026-11-28 | done (Mermaid code blocks and $…$ / $$…$$ maths rendered locally, lazy-loaded; live preview; saved unescaped for Obsidian; / menu entries) | Notes |
| B-043 | Obsidian: open two notes side by side (split view / tabs) | 2026-11-28 | done (two panes, each a full editor; open beside from the list, toolbar picker or Ctrl/Cmd+click a link; swap, close, remembered; stacks on narrow windows) | Notes |
| B-044 | Miro: align and distribute selected items; tidy stickies into a grid | 2026-11-28 | done (6 align buttons, distribute with equal gaps — the outer items stay, tidy into a grid in reading order; one undo step each) | Boards → selection toolbar |
| B-045 | Miro: comments on board items (yourself, as review notes) and dot-voting for workshops | 2026-11-28 | done (comment pins follow their item, resolve/reopen, Comments panel, encrypted on locked boards, migration 0026; vote mode with dots, results, clear, undo) | Boards |
| B-046 | Miro: presentation mode (frames become slides) and export as PNG / PDF | 2026-11-28 | done (frames become slides in reading order, outside is masked; PNG with images, PDF one page per frame via the print dialog) | Boards |
| B-047 | Miro: minimap and search within a board | 2026-11-28 | done (Ctrl+F find with next/previous, cards by live title; minimap click/drag to move, can be hidden) | Boards |
| B-048 | Miro: lock individual items in place (so they can't be moved by accident) | 2026-11-28 | done (Pin in place: not moved by dragging, arrow keys, align or tidy, no resize handle, not deleted until unpinned; still editable) | Boards → selection toolbar |
| B-049 | Miro: mind-map with automatic layout, and kanban / table widgets on a board | 2026-11-28 | done (mind map auto layout with Tab / Enter; kanban columns; table widget with paste from Excel / Markdown, migration 0027) | Boards |
| B-050 | Bug (found while building the lock): note autosave sent one save per keystroke; saves could land out of order and drop the last characters | 2026-11-28 | done — one save at a time, in order; regression test | Notes |
| B-037 | Verify AI features (incl. vision OCR) against the owner's own llama.cpp server | 2026-11-28 | waiting on the owner's test | — |

## Deferred / declined, with reasons

| ID | Item | Reason |
|---|---|---|
| D-001 | Live Microsoft Graph (Outlook) sync | Owner only needs a read-only overview; file import needs no network or IT approval. Revisit on request. |
| D-003 | Real-time multi-user collaboration on boards (Miro) / sync and publish (Obsidian) | The app is single-user and local-first by design (ADR-0002); "mostly for office", stays on this laptop. |
| D-002 | PostgreSQL as primary database | SQLite fits single-user local-first better (ADR-0001); Postgres stays possible behind the same ports. |

## How requests are handled

1. New request → add a row here immediately (ID, condensed wording, date, `idea` or `planned`).
2. Non-trivial items get a section in `roadmap.md` or a spec in `docs/specs/`.
3. When delivered, status becomes `done` with a pointer to where it lives.
4. Nothing is removed; scope changes are recorded as new rows or in the
   deferred table with the reason.
