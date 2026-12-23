# commands/

Ready-made shell scripts (macOS, Linux, WSL) so you never have to remember the steps.
They work from any directory and only touch this checkout and your data folder.

| Script | What it does |
|---|---|
| `serve.sh` | **The one you want.** Sets up the Python environment and web dependencies if missing, rebuilds the web app if the source changed, upgrades the database if needed (a backup is written first), then starts the app and opens your browser. If it is already running, it just opens the browser. |
| `refresh.sh` | **Everything in one:** repairs the `ppos` command, gets the latest version, stops the running app, builds, upgrades the database, starts again. Uses port 9876 the first time and remembers it; `--port N` changes it. If another program has the port, the next free one is taken. |
| `install-shell.sh` | Adds a `ppos` command to `~/.zshrc` (or `~/.bashrc`). Run it once. |
| `update.sh` | `git pull`, then dependencies, build and database upgrade. |
| `build.sh` | Rebuild the web app now. |
| `setup.sh` | First-time setup without starting the app. |
| `stop.sh` | Stop the running server (only a Personal OS process on that port). |
| `migrate.sh` | Show and apply database upgrades. |
| `backup.sh`, `doctor.sh`, `import.sh` | Shortcuts for `ppos backup`, `ppos doctor`, `ppos import`. |
| `demo.sh` | The app with made-up demo data in `~/PersonalProductivityDemo`, on port 8766. |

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
ppos stop            # stop it
ppos build | setup | demo | migrate
ppos backup          # anything else goes to the ppos program: backup, restore, export, import, doctor, pair, token …
ppos help
```

The installer writes one marked block at the end of your rc file (and keeps the previous file as
`~/.zshrc.ppos-backup`). Running it again replaces the block; `--remove` takes it out. If your rc file
already defines `ppos` (for example an older function that called itself), the installer points at those
lines: the new block comes last and wins, but you can delete the old lines.

Set `PPOS_NO_AUTO_MIGRATE=1` if you want `serve.sh` to stop instead of upgrading the database.
