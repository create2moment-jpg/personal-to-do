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
| 20 | 2026-12-22 | Mentions of a note's title are looked up in the full-text index; a small index lists the few notes with characters it reads differently | Reading every note in one query and searching in Python | Ten times less work, and it stays quick as notes grow. The small index keeps the results exactly the same | Easy: one function and one index |
| 21 | 2026-12-22 | The speed test counts work: SQL statements, rows and SQLite steps | Limits in milliseconds | A time limit fails on a busy machine or has to be so high that it finds nothing. Counting finds the slow versions reliably: 8 of the 32 reads fail on the code before B-081 | Easy |
| 22 | 2026-12-22 | Everything kept in memory for a data folder is in one `Workspace` object; the request asks `current_workspace` for it | A context variable; caches in modules with the data folder as key | An object can be passed on, tested and thrown away. A context variable gets lost in background threads, and a key that someone forgets mixes two people's data. A test finds new stores in modules | Easy |
| 23 | 2026-12-22 | The web app's types are written by a small script of our own (`scripts/web_types.py`) and checked by a test | The npm package openapi-typescript (MIT) | The script is about 150 lines and needs no new dependency. The check runs with the other Python tests; the package would need Python and Node together in one CI job. It only knows what our schema uses and stops at anything else | Easy: the package can write the same file |
| 24 | 2026-12-22 | A move changes only the home of a note, not its version or "last changed" date | Treating a move as an edit | Text being typed never conflicts with a move, locked notes can be moved, and tidying up does not reorder the list | Easy |
| 25 | 2026-12-22 | An archived note remembers its project or area | Forgetting it | It can go back, and the vault export can say where it came from | Easy |
| 26 | 2026-12-22 | Projects are the note homes under "Projects"; there is no second list of project folders | Separate folders for notes | One name to change, one thing to archive | Medium |
| 27 | 2026-12-22 | Notes opens on "All notes" without the archived ones; typing words searches the Archive too | Opening on the Inbox, or showing archived notes everywhere | Nothing seems to have disappeared after the update, and a search never hides a note | Easy |
| 28 | 2026-12-22 | The vault export has a folder per home, no longer per kind | Keeping folders per kind | The same order in every Markdown app; the kind is still in the front matter | Easy |
| 29 | 2026-12-22 | Undo of a folder step is sent back by the app (what was there before), and applied in one transaction | Keeping a history of steps in the database | No new table; the same idea as for moved notes. If the folders were changed again since, a folder that no longer fits goes to the top, and a new folder or project that is in use now stays | Easy |
| 30 | 2026-12-22 | A folder that becomes a project puts the notes of its sub-folders into the project too, after asking | Refusing it, or giving projects sub-folders | A project stays one simple place; Undo brings the folders back | Medium |
| 31 | 2026-12-22 | "Move everything" to a place without folders leaves the empty sub-folders where they are | Deleting them | Nothing is deleted unless asked | Easy |
| 32 | 2026-12-22 | Turning a project's notes into a folder keeps the project, and archived notes still remember it | Deleting or archiving the project | Its tasks and dates are not the notes' business | Easy |
