# Decision log

Choices made while building, so the owner can review them after phases 6 and 7 (R-051). Each entry says what
was chosen, what else was possible, why, and how hard it is to change later. Large technical decisions
also get an ADR in `docs/adr/`.

| # | Date | Choice (A) | Instead of (B) | Why | Changing it later |
|---|---|---|---|---|---|
| 1 | 2026-12-21 | Keep SQLite in one local file | PostgreSQL or a cloud database | One person, one laptop: no server to run, and Today, Week and search answer in under 60 ms with 20,000 tasks | Medium: storage sits behind an interface |
| 2 | 2026-12-21 | Vault in its own encrypted file, standard `age` format | Tables in the app database, or our own format | Stays out of search, AI, exports and logs; opens without this app | Easy before real use, medium after |
| 3 | 2026-12-21 | Vault syncs to a separate private repository | The code repository | A leak or a wrong setting in one does not expose the other | Easy |
| 4 | 2026-12-21 | Whole-app backups go to a folder or USB disk | Git | Each backup is a large new file that Git would keep forever | Easy |
| 5 | 2026-12-21 | Every note has one home, plus links and tags | Tags only, or free folders | Always one obvious place to look; tags alone drift over the years | Medium: home names can be changed freely |
| 6 | 2026-12-21 | Reads and writes open the database in separate, explicit modes | Upgrading a read to a write when needed | The upgrade can fail when two requests overlap; a mistake in the explicit mode fails loudly in tests | Easy |
| 7 | 2026-12-22 | Deleted items stay until the owner removes them | Removal after 30 days | Owner's rule (R-047) | Easy |
| 8 | 2026-12-22 | A layout is one versioned document | Separate settings for each panel | One thing to switch, copy, export and back up | Medium |
| 9 | 2026-12-22 | Standard layouts are read-only; editing makes a copy | Editing them directly | There is always a known good layout to return to | Easy |
| 10 | 2026-12-22 | Week keeps its lanes inside a layout | Week as a free widget grid | Its status-by-day structure is what makes it useful | Medium |
| 11 | 2026-12-22 | For several users: one workspace folder per person (proposed) | One database with a user id on every table | One missed filter could show private notes to someone else; separate folders cannot mix | Hard: that is why it is prepared early |
| 12 | 2026-12-22 | No start at login; a built version was removed again | Keeping it switched off | The owner does not want start-up tasks on the office PC, and the review found most serious problems there. Unused code still has to be maintained | Easy: the code is in the Git history |
| 13 | 2026-12-22 | Anything that stores or deletes the owner's text is reviewed before it is pushed | Push first, review after, as for everything else | The Scratchpad was pushed first and its review found ways to lose text | Easy |
| 14 | 2026-12-22 | "Empty trash" deletes exactly the items that were on screen; anything else is skipped | Deleting whatever is in the trash at that moment | Reviews showed twice that more could be deleted than the dialog said | Easy |
| 15 | 2026-12-22 | GitHub checks run on Linux for each code push; Windows and macOS only for releases or by hand; text-only pushes run nothing; a newer push replaces an older run | Everything on every push | The account reached its GitHub spending limit; Linux is the target | Easy |
| 16 | 2026-12-22 | Architecture, vault, backups, organised notes, the note editor and "ideas become work" are built side by side; each is reviewed and pushed on its own | One topic after the other, as agreed before | The owner asked for more workers and combined phases; the parts touch different files | Easy |
| 17 | 2026-12-22 | Every item on a board is its own source in the Assistant, at most three per board | The whole board as one source, as in the global search | An answer can point at the sticky it relied on, and one full board does not hide the notes | Easy: the index is rebuilt from the boards |
| 18 | 2026-12-22 | A board is indexed 20 seconds after the last change, in the background | On every save | Saving happens about once a second while typing; the local model would run all the time | Easy: one number |
| 19 | 2026-12-22 | Turning board items into work is one call with a key; ids are derived from the key | Many small calls, or a table of used keys | All or nothing, and a repeated call makes no duplicates even after a restart, without a migration | Easy |
| 20 | 2026-12-22 | Undo of made tasks and notes moves them to the trash and keeps what was edited | Deleting them for good, or taking edited ones along | Nothing the owner typed can be lost | Easy |
| 21 | 2026-12-22 | Copying text out of a locked board needs an explicit yes | Refusing it, or doing it silently | The owner may want it, but must know that the copy is not locked | Easy |
| 22 | 2026-12-22 | The brainstorm helper proposes and stores nothing; approved parts go through the same calls and undo as board items turned into work | Saving proposals in the database | No new table, and one way to apply and undo. A proposal not approved before the page closes is asked for again | Medium |
| 23 | 2026-12-22 | Locked boards are never given to the local model, even while the lock is open | Asking each time, as for copying to a task | Models and their logs are outside the lock | Easy |
| 24 | 2026-12-22 | Before undo removes a made task, note or project, every table is searched for a mention of it | A list of known links | A link added later cannot be forgotten, and in doubt the thing stays | Easy: tables that do not count are listed in one place |
