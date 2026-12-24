# Private data, backups and upgrades

## Where data lives

`PPOS_LOCAL_DATA_DIR` (default `~/PersonalProductivityData`):

```
PersonalProductivityData/
├── db/ppos.sqlite3      canonical database (+ -wal/-shm while running)
├── notes/               reserved (currently empty): notes live in the database
├── documents/           original documents, content-hashed (ab/abcdef….pdf), 0600
├── boards/              board images, content-hashed; removed only when you ask (Free up space)
├── indexes/  cache/     derived, rebuildable (indexes/ is reserved)
├── ai/                  reserved (currently empty)
├── config/              private configuration
├── vault/               passwords and keys, always encrypted (age), with all previous versions
├── backups/             verified backup archives
└── exports/             JSON exports
```

Which folder is used is decided by `PPOS_LOCAL_DATA_DIR` (environment, the `.env` in the
install folder, or `~/.config/ppos/.env`) or `--data-dir`; the current working directory
plays no part. `ppos serve`, `ppos backup` and `ppos doctor` print the folder in use.

The app refuses to run if this directory is inside the repository (or the
repository is inside it).

## Backup

```bash
ppos backup                          # -> PPOS_LOCAL_DATA_DIR/backups/ppos-<ts>-manual.tar.gz
ppos backup --dest /mnt/usb/ppos     # somewhere else (recommended: off-machine too)
# or set PPOS_BACKUP_DIR=/mnt/usb/ppos once: the app's own backups (Settings → Backup & restore)
# and `ppos backup` then default to that folder instead of PPOS_LOCAL_DATA_DIR/backups
ppos backup --encrypt                # passphrase-encrypted: ...tar.gz.enc
```

The archive holds a consistent SQLite snapshot (online backup API — safe while
the app runs), the encrypted password vault (`vault/`, still encrypted inside a plain backup), every file except `cache/`, `backups/`, `exports/` and this install's
credentials (`config/api_token`, `config/devices.json` (which also holds each browser's hashed bind secret), `config/pairing_codes.json`), and a
`manifest.json` with SHA-256 checksums, app version and schema version.
Archives are `0600`. **Use `--encrypt` for anything that leaves this machine**
(USB stick, cloud drive): the archive is encrypted with AES-256-GCM using a key
derived from your passphrase with Argon2id (256 MiB of memory, 3 passes; the settings are in the
file's header, and backups made with the older scrypt setting stay readable), in authenticated 1 MiB chunks, so a
wrong passphrase, a changed byte, a cut-off file or reordered chunks are all
detected. The unencrypted archive is never left on disk. The passphrase is
asked twice, or read from `PPOS_BACKUP_PASSPHRASE` for scheduled jobs. There
is no recovery without it — store it in your password manager.

**Credentials are not in backups.** The API token and the list of paired browsers belong to this
install, not to the data: if a backup carried them, restoring an old one would bring back browsers
you had signed out (`ppos pair --revoke`), and a stolen backup would contain the key to the API.
A restore therefore keeps this install's live token and paired browsers (and ignores the ones an
older backup still holds). On a new machine, restore, then run `ppos serve`: it creates a token and
asks you to pair the browser again.

**Backups made by an older version still contain them.** Before this version, an archive held `config/api_token` and
`config/devices.json` (the key to your API and the list of paired browsers). Restoring such an archive ignores both, but
the archive on your USB stick or cloud drive still carries them. If it is somewhere other people could read it, delete it
(a new backup replaces it), or at least make the old token useless: set a new one (`PPOS_API_TOKEN`, or delete
`config/api_token` and restart) and sign every browser out with `ppos pair --reset`.

**Words read from pictures are part of the database.** Backups made while **Words in pictures** is on (or after a
picture was read by hand) hold the words, also of pictures you lock later. Locking removes them from the data folder,
not from older backups.

**"Back up now" checks what it made.** The database is checked first, then the finished file is read back and every checksum
compared (an encrypted one is opened with its passphrase). A file that fails is not kept. `ppos backup` does neither, so a
damaged database can still be copied with it.

### A scratch folder of your own (`PPOS_STAGING_DIR`)

While a copy or backup is made, or an encrypted file is opened for a restore, unencrypted files of your data lie in a
temporary folder, normally beside the data folder (inside it where that is not possible). `PPOS_STAGING_DIR` puts them
elsewhere, for instance on a disk with more room. Several installations may share that folder. The restore itself still
unpacks beside the data folder.

A crash can leave such a folder (`ppos-scratch-…`) behind. The next start of the app or of a `ppos` command removes it
when all of this is certain: this installation (this data folder, on a computer with the same name) made it, no process
works in it, everything in it belongs to your user, and nothing is mounted in it (bind mounts included). Each folder carries a note of who made it
(`.ppos-scratch.json`) and is locked while in use.

Anything else is never touched and is named in Settings → Backup & restore, with the reason: leftovers of earlier
versions, those of other installations, a damaged note, another user's files, a file system without file locks. Such a
folder may hold your data unencrypted; delete it yourself when no copy, backup or restore is running. On Windows nothing
in this folder is removed by itself; it is only named. A container or computer that was renamed (a re-created Docker
container gets a new name) only names what was left before.

The folders you have used are noted in `config/staging-places.json` (not part of backups), so changing or removing the
setting does not lose them; one that is not there now is skipped.

## Automatic copies in a second place

Settings → Backup & Data → **Copies in a second place**. Off until you set it up.

1. Connect a USB disk or network share, or pick a folder that a sync program uploads. Create a folder for the copies.
2. Enter the full path of the folder and a passphrase (at least 12 characters, best five or more random words). **Write the
   passphrase down and keep it away from this computer**: it is not stored, and without it the copies cannot be opened.
3. The first copy is made at once, then one a day while the app is open. If the disk is not connected, it is made when it is.
   After 7 days without a good copy (you can change that) a note appears at the top of the app.

The page says when the last good copy was made, how many there are and how much space they take. A copy counts only after it was
read back from the folder and compared. Every copy is kept unless you set a limit; then the oldest are deleted after a newer one
was checked. Nothing else in the folder is ever changed or deleted. Leave the small text file `personal-os-copies-....txt` there:
it tells the app that the right disk is connected.

If the passphrase is lost, the copies made with it stay closed for ever. After a change, the older copies open only with the old one.

### A OneDrive folder (Office 365)

An option, never the default. Personal OS does not sign in to OneDrive and does not use the network for this: **a program on this
computer** (OneDrive itself on Windows and Mac, one of the clients below on Linux) keeps a folder in step, and the copies go into that
folder. Not tried with a real OneDrive yet; the folders, settings and file marks were imitated in tests.

Settings → Backup & Data → Copies in a second place → Set up… → **A OneDrive folder**. Pick one of the folders it found; the copies get a
folder of their own in it, `Personal OS copies`. With copies already set up: **Find OneDrive…** next to the folder.

- **Copies there are always encrypted.** Their name, size and date can be seen by whoever can look into that OneDrive. If it belongs to
  your company, its rules decide what you may keep there.
- **"Last good copy" means: written and checked on this computer.** OneDrive brings it up afterwards, and Personal OS cannot see whether it
  arrived, or whether OneDrive is paused or full. Look now and then in the browser for the newest `ppos-copy-…` file and its size.
- **Deleting:** as everywhere, nothing is deleted unless you set a limit, and then only own older copies after a newer one was checked. What
  is deleted in the folder, OneDrive deletes on its side too. **In a synced folder at least three copies stay** (a smaller limit counts as
  three), and an old one goes only when a later copy is made, after the newest was read again and is whole: it may not have left this
  computer yet. So there can be one more than the limit. This applies also when only the name of the folder looks like a synced one.
- **Files that are only online** (cloud symbol) are not opened, because that would download them. They do not count for the limit and are
  not deleted. To restore one, choose "Always keep on this device" first, or let the restore wait for the download. A file
  that has not arrived completely is refused ("not fully downloaded yet"), and nothing is changed.
- **Second versions** such as `ppos-copy-…-LAPTOP.enc`, made by a sync program, are left alone and can be restored like the others.

*The commands, options and file places below were checked against the projects' own documentation and source on 2026-12-23, not run.*

**Linux, with the client "onedrive" (abraunegg):**

1. Install it the way [its install page](https://github.com/abraunegg/onedrive/blob/master/docs/install.md) says for your system. On Debian,
   Ubuntu and Mint **not** with plain `apt install onedrive`: the project calls that version outdated and names another package source.
   Fedora's own package (`sudo dnf install onedrive`) is fine.
2. Sign in once: run `onedrive` without options and follow what it says.
3. See which folder it uses: `onedrive --display-config`, the line `sync_dir`. The standard is `~/OneDrive`. Settings are in
   `~/.config/onedrive/config` (or `/etc/onedrive/config` when there is no file of your own).
4. Try it without changing anything: `onedrive --sync --verbose --dry-run`. Then once for real: `onedrive --sync --verbose`.
5. Let it run by itself: `systemctl --user enable --now onedrive.service`.
6. Set up the copies in Personal OS as above. Three settings can keep them on this computer: `download_only` must be `"false"`; `skip_size`
   (in MB) `"0"` or above the size of a copy; with a file `sync_list` next to the settings, add the line `/Personal OS copies/` to it, below
   all lines that exclude something. After a change of `skip_size` or `sync_list` the client wants a new
   start once: `systemctl --user stop onedrive.service`, `onedrive --sync --resync --dry-run`, the same without `--dry-run`, then start
   the service again. It forgets what it knew about both sides; where a file differs, the one online stays and the local one is kept as a
   second version. Read its own warning first.
7. After the first copy: `onedrive --display-sync-status` says `IN SYNC` when nothing waits any more, and
   `systemctl --user status onedrive.service` whether it runs. Then look in the browser.

While a copy is written in a synced folder it is called `~ppos-copy-….enc.tmp`. This client and Nextcloud leave such names out by
themselves. For OneDrive's own program and Dropbox this could not be looked up: there the unfinished file may be uploaded, and then once
more under its final name. The second versions of this client are called
`…-<computer>-safeBackup-0001.enc`.

**Linux, with rclone:** `rclone config` (type `onedrive`; here named `onedrive`), then
`mkdir -p ~/OneDrive && rclone mount onedrive: ~/OneDrive --vfs-cache-mode writes --daemon`. It uploads a few seconds after a file is
closed. **Without `--vfs-cache-mode writes`** each copy is downloaded again to check it, and a failed upload is not repeated. After a
restart of the computer it has to be started again; until then the app sees an empty folder without its note and writes nothing.

**Linux, with onedriver:** it fetches a whole file when it is opened and has no mark for those it already has. So older copies are never
looked into, **your limit does nothing there**, and the page says so. It takes no files while the computer is offline.

**What is read again:** without a limit no older copy is opened. With one, the start of each own copy is read once and again before it is
deleted, and the newest one is read as a whole before an older one goes. With rclone that can download one copy for each new one.

### Never keep the data itself in a synced folder

The data folder (`PPOS_LOCAL_DATA_DIR`) holds a live database. OneDrive, Dropbox, Google Drive, iCloud and Nextcloud can upload it while it
changes, put an older state back or make a second one, which damages it, and it goes up unencrypted. Settings → Backup & Data and
`ppos doctor` warn when the folder seems to lie in one, and list the steps out of it. The app never moves it by itself. They warn in the
same way when the folder for the backups (`PPOS_BACKUP_DIR`) lies in one: the daily backups and the safety backups are not encrypted. It knows the
usual names of these folders and the programs' own settings; other programs, or "Desktop & Documents" in iCloud, it does not notice.

**Two computers on one folder** do not count or delete each other's copies: the name of a copy holds a short mark of the computer that
made it (it says nothing about the computer). The mark comes from an id in your own folder for program state, outside the data folder and
in no backup: `~/.local/state/personal-os/computer-id` (Windows: `%LOCALAPPDATA%`, macOS: `~/Library/Application Support`). If that file is
lost, or in a container that is made anew, the older copies count as another computer's and the limit leaves them. Copies made before
2026-12-23 have no mark: in a synced folder the limit never deletes them, so delete the ones you no longer need yourself; in any other
folder they count like the rest, as before. If a computer was cloned with everything on it, both have the same id: the page then says that
another computer with the same id writes here, and to delete that file on one of the two. Two copies of the data folder on
the *same* computer are not told apart. A second computer is still best set up on its own (a restore leaves the set-up behind).

**If the database is damaged,** neither this copy nor the daily backup is made, the app says so, and no older one is deleted. Restore
the newest backup from before the damage: Settings → Backup & Data. The damaged data is kept in the safety backup.

**If the database file is gone or empty** although there are backups, the app does not start with an empty one (its daily backups would
push out the good ones). It stops and says what to do: `ppos restore <file> --force`, or, to start empty on purpose, rename the data
folder; a new one is made at the next start.

An automatic daily backup deletes at most one older automatic backup, the oldest, when there are more than the number you chose. Backups
dated in the future (the clock was wrong) do not count and are kept until their date has come.

**To restore, also on a new computer,** you need one file (`ppos-copy-<date>-....tar.gz.enc`) and the passphrase:

- in the app: Settings → Backup & Data → Restore from a file (up to 2 GB), or
- in a terminal: `ppos restore <file>`, then `ppos migrate up` if the app says so.

Everything comes back: notes with pictures, documents, boards, locked notes and boards (with the lock password from the time of the backup), the
Scratchpad and your settings. The copies themselves have to be set up again on the new computer.

Try it once: restore into an empty folder with `ppos --data-dir /tmp/try-restore restore <file>` and look at it with
`ppos --data-dir /tmp/try-restore serve --port 8770`. Delete that folder afterwards; it is a readable copy of your data.

How the app encrypts without knowing the passphrase, and what this does not protect against:
[ADR-0008](adr/0008-copies-in-a-second-place.md).

## What is locked or deleted for good

When you lock a note or board, delete something for good or empty a trash, its text is overwritten in the database file, in the search
index and in SQLite's log (`-wal`), not only marked as free. If something is reading the database at that moment, the log is cleaned at the
next use of the app.

- **Locked with an earlier version:** the database file can still have pieces of that text. The app cleans the whole file **once**, by itself,
  in the background after the next start (or after the next lock). It makes a normal backup first (`...-pre-clean-up.tar.gz`), needs free
  disk space of about six times the database, and tries again if it cannot: at the next start or lock, or a day later when the backup was
  already made. That backup does **not** hold the old text (its copy is cleaned too; for old titles see below), and you can delete it like any other when you no longer
  need it. While it runs, SQLite keeps a working copy of the database in the system's temporary folder (readable by you only, and gone at the
  end). To have it elsewhere, start the app with `SQLITE_TMPDIR=<folder>` (macOS and Linux).
- **New backups** hold none of these pieces.
- **Older backups** were made while the text was open, and **still hold it**. The app deletes none of them. If that matters to you, delete
  them yourself in Settings → Backup & Data, in your second place, and wherever else you keep copies.
- **Pictures** of what you lock are encrypted too (`note-files/locked`, `boards/locked`), its older versions and the trash included. A picture
  that something unlocked uses as well stays readable, and the app says how many; it is encrypted once the last unlocked use is gone. For
  what you locked with an earlier version, this is done once, in the background after the next unlock, with a normal backup first
  (`...-pre-lock-pictures.tar.gz`). That backup and older ones **still hold the open pictures**. An older version of the app shows such a
  picture as missing; it is not lost.
- **Drawings** on a board you lock are encrypted too: the points of each stroke and the pen's pressure. For boards locked with an earlier
  version this is done once, in the background after the next unlock. No backup is made for it (it would hold the points once more); each
  board is changed as a whole or not at all, and compared first. **Every backup made before that unlock still holds the points.** Where a
  stroke is, how large it is, its colour, its pen and very roughly how many points it has (up to 64, 128, 256 …) stay readable: that can hint at the look of the
  handwriting (how many strokes, where), but not what they form. An older version of the app does not open
  such a board and says "a drawing is a list of x,y points". Nothing is lost: update the app, and the board opens.
- **Earlier versions** of a board you lock are encrypted with it, with their names and what changed in words, those from before too.
- **Earlier titles** of a locked note or board are removed from the history (`audit_log`), and encrypted in the versions of a note. The
  present title stays readable. For what you locked with an earlier version, the history is done at the next start (a few rows, no backup)
  and the versions at the next unlock, as that needs your password. **Every backup made before that unlock still holds the old titles of
  those versions**, one named `pre-clean-up` too: it holds none of the old text, but it can hold these titles.
- **Copies and templates** made from a board (**Make a copy**, **Save as template**, a copy of an earlier version) are boards of their
  own: what was made from a board you lock stays readable. The lock question names them and opens them; lock or delete them there.
- **Not covered:** the present title, `[[links]]` and tasks elsewhere that repeat the words of a locked note, pictures your browser showed before you locked them (the app asks it to forget them), exports you made, and what a disk or its snapshots keep of
  overwritten files. Disk encryption helps against that.

## Free up space

Settings → Backup & Data → **Free up space** shows where the space goes and, when asked, lists the pictures and files
that nothing uses any more. Nothing is removed by time or by itself. A file counts as used when its name stands anywhere
in the app's data (also earlier versions, the trash, locked notes and boards), and for an hour after it was added.
An editor that is still open can bring a link back, so a file is offered and removed only when two looks at least 24 hours
apart both found it unused. The app looks by itself once a day while it is open and nothing is being saved, after the
daily backup; with something locked and the lock closed it does not look. What the looks found is kept in
`config/unused-since.json` (file names, which are hashes, and times). A clock that is set ahead does not count as a day:
the second look must also be at least four hours of running after the first, or in another run of the app. Looks more than two days apart (the app was off, the lock stayed closed) do not count
together: every file waits anew. While something locked cannot be read, nothing is listed. After any
restore (in the app, from the terminal, or Put back) there is no record, so the day starts again. A record that is damaged
is started again.
Files not named as the app names them are never listed or touched.

Known gap: a file that was unused at both looks, was put back into a text in between and taken out again just before the
removal, is still removed, although an editor open since then could bring the link back. The same holds for a use
between two looks that nobody saw, up to two days apart, and for a clock that is set a day or two ahead followed by a
restart of the app: the next look then counts the file as a day old.
A clock set back after a long time without a look, together with a restart, can hide a use in the same way.
With something locked, the lock has to be open. Removing is for good; backups made before still hold the files, and
backups themselves are not removed there.

## Restore

```bash
ppos restore path/to/backup.tar.gz            # into an empty data dir
ppos restore path/to/backup.tar.gz --force    # the same, without asking
ppos restore --undo                           # swap back to the data from before
```

Close the app first: `ppos restore` refuses while Personal OS runs with that data folder. It prints the data folder and the backup
with the number of notes, boards and tasks in each (locked ones counted, never titles) and when each last changed. When there is
data to replace it asks you to type `yes`; `--force` prints the same and does not ask. At the end it prints the undo command.

`ppos restore --undo` swaps the data folder with the newest set-aside folder, by renaming the two: nothing is copied or deleted, and
running it again swaps back. Older set-aside folders are in Settings → Backup & Data. A folder you named yourself is renamed only
when no other is there and you type `yes`, never with `--force`. A restore made in the app normally leaves no set-aside folder;
go back with its safety backup in Settings.

Restore verifies every checksum in a staging directory first. When it replaces data,
the current data dir is **moved aside** to
`<data_dir>.pre-restore-<timestamp>` (a full plaintext copy; `ppos uninstall`
lists it and you delete it yourself); existing backups are carried over. The
in-app Restore makes a safety backup first and, once that is verified, removes
the moved-aside copy again. It is removed only when everything in it is in that
backup, is back in the data folder, or is something the app makes again (its cache);
otherwise it is kept and listed in Settings.

**Your own files in the data folder** (and your links, empty folders and what is in `exports/`) are in no backup. A
restore puts them back where they were. When a name is taken in the restored data, or a disk is mounted there, they stay in
the moved-aside folder, and you are told. While it runs, the app answers writes with
"Restoring — try again in a moment", and other open tabs ask you to reload. If the backup is from an older schema, run `ppos migrate up`
afterwards.

**The password vault is not rolled back.** If this computer has a vault, a restore (in the app, with `ppos restore`, or Put back)
keeps it, so passwords saved after the backup stay. The vault of the backup is added to its previous versions. A computer
without a vault gets the one from the backup.

If you changed the vault's passphrase, forgot the new one and still know the old one: `ppos vault set-aside` moves the current
vault file to the previous versions (it asks first and deletes nothing). Then the app lets you open an older version.

The vault can also keep an encrypted copy in a private Git repository of its own (`ppos vault sync setup`). Its set-up is in `vault-sync/` in the
data folder; it belongs to this computer, so no backup carries it, and a restore leaves it as it is.

If you set up the way back in (a code sent to your own mailbox and three answers), its file `vault/vault_recovery.json` is part of every
backup. A restore keeps the one that belongs to the live vault. After you renew or turn it off, **older backups still contain the old one**:
together with the old code and the answers it opens the vault of that time, and today's vault too as long as you keep the same passphrase.
If the code may have leaked, choose a new passphrase in the same step.

If the way back in was turned off or renewed on another computer, the sync moves this computer's file to `vault/versions/`, with a name that
begins with `way-back-`. Nothing is deleted, the app does not use it any more, and backups and restores treat it like the previous versions of the vault.

If `vault/` or something in it is a link, the backup stops with a message: it would otherwise miss your passwords.

## Export

**Settings → Backup & Data → Export everything** makes a zip to read without the app. It is not a full copy to restore from (that
is the backup). It holds: notes (Markdown), boards (PNG, SVG, PDF),
tasks, weeks, meetings and more as tables (CSV), your files and an `index.html` that lists them. It is built in memory, never written into
the data folder and sent nowhere. Locked notes and boards are left out and listed, unless you ask for them with the lock open;
then **anyone who has the zip can read them**. Not in it: passwords, boards as editable data, earlier versions, the trash, the
activity history, meeting-series templates and offers, imported calendar files, workflow schedules and runs, saved note views,
words read from pictures, what was taken out of documents, and settings. One export runs at a time, and it takes at most 1 GB of
pictures, files and texts (the server needs about that much memory, plus 100 MB). With 5,000 notes of 300 words it needed about
10 s for a zip of 5 MB; 1 GB of pictures took 32 s.

`ppos export` writes all your data to a single JSON file — readable without
this app. The tables are discovered from the database schema, so every
feature (tasks, notes, meetings, sprints, goals, skills, reviews, career
evidence, Prompt Book, document metadata and extracted facts, settings) is
included automatically. Only derived data is left out and listed under
`excluded`: the full-text index and search-by-meaning vectors, both rebuilt by
the app. Original document files stay in `documents/` (see
`documents[].storage_path`) and are part of every backup.

Earlier versions of boards (`board_versions`) are compressed: `content` is base64 of zlib-compressed JSON, the list of items.

Locked notes and boards are in it encrypted, together with the lock's encrypted keys, as in a backup. Whoever gets the file can
try passwords for as long as they like, so treat it like a backup and use a strong lock password.

## Notes written in another program

Opening a note never changes it. **As soon as you type one letter in it, the whole note is saved in this app's way of writing
Markdown**, not only the line you typed in. Every word stays and the note looks the same, but a comparison (Git, a sync program) can
show many changed lines the first time. After that it stays the same, and only what you edit changes. What is written differently:

| In the file | After the first edit |
|---|---|
| List signs `*` and `+`; sub-lists indented with a tab or four spaces | `-`; two spaces |
| `__bold__`, `_italic_` | `**bold**`, `*italic*` |
| A heading underlined with `====` or `----`; `# Heading #` | `# Heading`, `## Heading` |
| Tables: `|---|:--|`, rows without the outer `|`, columns lined up with blanks | `| --- | :--- |`, one blank on each side of a cell |
| Lines such as `***` or `* * *` | `---` |
| Code fences `~~~` | three backticks |
| Blanks at the start and end of a line, two or more blanks between words | taken away, one blank (two at the end of a line stay: they are a line break) |
| Several empty lines; no empty line after a heading | one empty line |
| `>` missing on the second line of a quote | written on every line |

What the app cannot write back with the same meaning (HTML, code indented with a tab, lists that mix signs or are numbered `1)`,
and similar) is kept exactly as it is, sign by sign, and shown as a source block. Front matter, Windows line endings and the empty
lines at the end of the file are kept, too.

## Upgrading the code

Bundle users: see "Upgrading (bundle users)" in the README (back up, unzip the new bundle, copy `.env`, run the installer, `ppos migrate up`). From a Git checkout:

```bash
git pull
pip install -e ".[dev]" && (cd apps/web && npm ci && npm run build)
ppos migrate status
ppos migrate up        # takes a backup automatically, then migrates
```

If you skip `migrate up`, the app refuses to start rather than migrating
silently. `ppos doctor` checks the boundary, schema version and database
integrity.

Going back below migration 0042 (`ppos migrate down`) drops the areas, the homes of the notes and the saved views; every
note stays, with its text, history and project. Take a backup first if you may want them back.

## Moving to another machine / mirroring the code

Code: push to any remote, e.g. an office mirror (`git remote add office …`).
No data is involved. Data: `ppos backup`, copy the archive, `ppos restore` on
the new machine.

## When the disk is full

The app then cannot even open its database. It says so at the start, in `ppos doctor` and in one banner in the page. What was saved is still
there. Free some space (the message names the app's own biggest things; old backups and exports can be moved to another disk) and
the page goes on by itself; after a failed start, start it again. A warning comes earlier: under 300 MB free, or when the next daily backup may
not fit. The app never deletes anything to make room.
