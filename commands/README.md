# commands/

Ready-made shell scripts (macOS, Linux, WSL) so you never have to remember the steps.
They work from any directory and only touch this checkout and your data folder.

| Script | What it does |
|---|---|
| `serve.sh` | **The one you want.** Sets up the Python environment and web dependencies if missing, rebuilds the web app if the source changed, starts the app and opens your browser; the app upgrades the database if needed (a backup is written first). If it already runs with your data folder, on any port, nothing is built and the browser is opened there. If another program has the port, the next free one is used. |
| `refresh.sh` | **Everything in one:** repairs the `ppos` command, gets the latest version, stops the running app, builds, starts again. Prefers port 9876 the first time and remembers it; `--port N` changes it. While another program has that port, the app runs on the next free one. |
| `install-shell.sh` | Adds a `ppos` command to `~/.zshrc` (or `~/.bashrc`). Run it once. |
| `voice.sh` | `install`, `status` or `remove` the speech model for speaking instead of typing (the same as `ppos voice`). |
| `update.sh` | `git pull`, then dependencies, build and database upgrade. **Settings → About → Updates**: **Check for updates** (nothing is looked up before you press it), then **Update now**.

Updating runs the code from the address `origin` names, with your rights: whoever can push to its `main` decides what runs.

1. It saves your open text and backs up (`backup.sh`; a second try keeps the same backup while nothing changed, and no old
   backup is deleted).
2. It fetches `origin`'s `main` and builds that commit in a folder of its own (`git worktree`, in `<data folder>/cache/update/`),
   with its own web packages, and its own Python environment when the Python packages changed. The app folder stays as it is.
3. It stops the server, moves the app folder forward to exactly that commit (`merge --ff-only`, git hooks off), installs changed
   Python packages into `.venv`, prepares the data, swaps in the build and starts `serve.sh` with the same port, address and data folder.

It does not move the folder when a tracked file was changed, a commit was made meanwhile, or a file of yours (ignored ones too) is
where the new version writes. If the new version cannot be installed or does not start and the data was not changed, code, build and
packages go back (`read-tree -m` and `update-ref`, which refuse to overwrite anything); if the packages cannot be installed again,
run `commands/update.sh`. A file of yours that appears in the instant before the old files are written is renamed to
`<name>.yours-<time>`, not replaced. The new server runs in the background: `ppos stop` ends it. The update comes back on the same port: it waits for the old process to let go
and never moves to another one. Logs are in `<data folder>/cache/update/`.
If it was cut off, the page offers **Finish the update**; `ppos serve` or `ppos refresh` in a terminal work too.

It runs with the lock closed too (nothing locked is read in clear text). It needs a git copy on `main`, macOS or Linux, a browser on
the same computer, `origin` readable without typing a password, and 500 MB free in the data folder plus the room of a backup.

`ppos update` and `ppos refresh` take new versions the same way: only `origin`'s `main` (on another branch they say so and
change nothing), hooks off, and they stop, naming the file, rather than write over one of yours.
`ppos update` does nothing while the app runs with your data folder: stop it first, or use `ppos refresh`.

Every script shows what it takes with `-h` or `--help`, and does nothing else then. An option it does not know
stops it (exit code 2) before anything happens.

Every script accepts `--data-dir DIR`. Without it they use `$PPOS_LOCAL_DATA_DIR`, else `~/PersonalProductivityData`.

## The `ppos` command

```sh
commands/install-shell.sh --data-dir ~/PersonalProductivityData   # once; then open a new terminal
```

```sh
ppos                 # build if needed, upgrade if needed, serve, open the browser
ppos --port 9000     # the same with serve options (--no-open, --host …)
ppos update          # get the latest version and make it ready
ppos refresh         # all in one: latest version, stop, build, start (--port N to change the port for good)
ppos status          # is it running, where, which data folder and version
ppos stop            # stop it (--port N: whatever Personal OS listens there)
ppos debug           # the browser shows an old page? says why and what to do (only reads)
ppos logs            # every request, to scroll through; -f shows them as they come
ppos build | setup | demo | migrate
ppos backup          # anything else goes to the ppos program: backup, restore, export, import, doctor, pair, token …
ppos help
```

The installer writes one marked block at the end of your rc file (and keeps the previous file as
`~/.zshrc.ppos-backup`). Running it again replaces the block; `--remove` takes it out. If your rc file
already defines `ppos` (for example an older function that called itself), the installer points at those
lines: the new block comes last and wins, but you can delete the old lines.

Set `PPOS_NO_AUTO_MIGRATE=1` if you want the start to stop instead of upgrading the database.
