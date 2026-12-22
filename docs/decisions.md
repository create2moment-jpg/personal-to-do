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
| 19 | 2026-12-22 | Passwords become keys with Argon2id: 128 MiB for the lock, 256 MiB for encrypted backups | scrypt with a higher cost; one setting for both | First recommendation of OWASP; already in a package we use; more work for an attacker in the same waiting time (0.2 s and 0.5 s here) | Easy: the settings are stored with the data, and locks upgrade themselves |
| 20 | 2026-12-22 | Copies in a second place are encrypted with a public key; the private key travels in each copy, locked by the passphrase | Storing the passphrase, or asking for it at each start | Works unattended, nothing on the computer can open the copies, and one file plus the passphrase restores anywhere ([ADR-0008](adr/0008-copies-in-a-second-place.md)) | Easy: the format has a version, and old copies stay readable |
| 21 | 2026-12-22 | Every copy in the second place is kept unless the owner sets a limit | A default limit | Owner's rule: nothing is deleted by itself (R-047). The page shows the space used | Easy |
| 22 | 2026-12-22 | The set-up of the second place is not part of backups | Restoring it with the data | It holds this computer's folder and keys; a second computer must not write into the first one's folder unasked | Easy |
