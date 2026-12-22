# Private data, backups and upgrades

## Where data lives

`PPOS_LOCAL_DATA_DIR` (default `~/PersonalProductivityData`):

```
PersonalProductivityData/
├── db/ppos.sqlite3      canonical database (+ -wal/-shm while running)
├── notes/               reserved (currently empty): notes live in the database
├── documents/           original documents, content-hashed (ab/abcdef….pdf), 0600
├── boards/              board images, content-hashed; removed with their board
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
ppos backup                          # -> LOCAL_DATA_DIR/backups/ppos-<ts>-manual.tar.gz
ppos backup --dest /mnt/usb/ppos     # somewhere else (recommended: off-machine too)
# or set PPOS_BACKUP_DIR=/mnt/usb/ppos once: the app's own backups (Settings → Backup & restore)
# and `ppos backup` then default to that folder instead of LOCAL_DATA_DIR/backups
ppos backup --encrypt                # passphrase-encrypted: ...tar.gz.enc
```

The archive holds a consistent SQLite snapshot (online backup API — safe while
the app runs), the encrypted password vault (`vault/`, still encrypted inside a plain backup), every file except `cache/`, `backups/`, `exports/` and this install's
credentials (`config/api_token`, `config/devices.json` (which also holds each browser's hashed bind secret), `config/pairing_codes.json`), and a
`manifest.json` with SHA-256 checksums, app version and schema version.
Archives are `0600`. **Use `--encrypt` for anything that leaves this machine**
(USB stick, cloud drive): the archive is encrypted with AES-256-GCM using a key
derived from your passphrase with scrypt, in authenticated 1 MiB chunks, so a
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

## Restore

```bash
ppos restore path/to/backup.tar.gz            # into an empty data dir
ppos restore path/to/backup.tar.gz --force    # replace existing data
```

Restore verifies every checksum in a staging directory first. With `--force`,
the current data dir is **moved aside** to
`<data_dir>.pre-restore-<timestamp>` (a full plaintext copy; `ppos uninstall`
lists it and you delete it yourself); existing backups are carried over. The
in-app Restore makes a safety backup first and, once that is verified, removes
the moved-aside copy again (it is kept and listed in Settings only if the
safety backup could not be verified). While it runs, the app answers writes with
"Restoring — try again in a moment", and other open tabs ask you to reload. If the backup is from an older schema, run `ppos migrate up`
afterwards.

**The password vault is not rolled back.** If this computer has a vault, a restore (in the app, with `ppos restore`, or Put back)
keeps it, so passwords saved after the backup stay. The vault of the backup is added to its previous versions. A computer
without a vault gets the one from the backup.

If you changed the vault's passphrase, forgot the new one and still know the old one: `ppos vault set-aside` moves the current
vault file to the previous versions (it asks first and deletes nothing). Then the app lets you open an older version.

If `vault/` or something in it is a link, the backup stops with a message: it would otherwise miss your passwords.

## Export

`ppos export` writes all your data to a single JSON file — readable without
this app. The tables are discovered from the database schema, so every
feature (tasks, notes, meetings, sprints, goals, skills, reviews, career
evidence, Prompt Book, document metadata and extracted facts, settings) is
included automatically. Only derived data is left out and listed under
`excluded`: the full-text index and search-by-meaning vectors, both rebuilt by
the app. Original document files stay in `documents/` (see
`documents[].storage_path`) and are part of every backup.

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

## Moving to another machine / mirroring the code

Code: push to any remote, e.g. an office mirror (`git remote add office …`).
No data is involved. Data: `ppos backup`, copy the archive, `ppos restore` on
the new machine.
