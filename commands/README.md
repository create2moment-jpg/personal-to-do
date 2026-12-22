# commands/

Ready-made shell scripts (macOS, Linux, WSL) so you never have to remember the steps.
They work from any directory and only touch this checkout and your data folder.

| Script | What it does |
|---|---|
| `serve.sh` | **The one you want.** Sets up the Python environment and web dependencies if missing, rebuilds the web app if the source changed, upgrades the database if needed (a backup is written first), then starts the app and opens your browser. If it is already running, it just opens the browser. |
| `install-shell.sh` | Adds a `ppos` command to `~/.zshrc` (or `~/.bashrc`). Run it once. |
| `update.sh` | `git pull`, then dependencies, build and database upgrade. |
| `build.sh` | Rebuild the web app now. |
| `setup.sh` | First-time setup without starting the app. |
| `stop.sh` | Stop the running server (only a Personal OS process on that port). |
| `autostart.sh` | `enable`, `disable` or `status`: start the app in the background when you log in (Linux; opt-in, no sudo). See below. |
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

## Start at login (Linux, opt-in)

```sh
ppos autostart enable     # or commands/autostart.sh enable
ppos autostart status
ppos autostart disable
```

After a restart the app is simply there: open `http://127.0.0.1:8765/` (or type `ppos`, which then only opens the browser).

- It runs `ppos serve --service` with the **same data folder and port** you use now, with absolute paths, no browser window and no sudo.
  The file is a systemd *user* service, `~/.config/systemd/user/ppos.service`. Where there is no systemd user session it
  falls back to a desktop autostart entry, `~/.config/autostart/personal-os.desktop` (it starts the app at your next graphical
  login, but nothing restarts it after a crash).
- A crash is restarted after 10 seconds, at most five times in five minutes; after that it stays stopped until your next login or `ppos`.
- The log is `~/.local/state/ppos/ppos.log` (private to you, about 1 MB plus three older files). It never holds a pairing link:
  a background start does not make one. Run `ppos pair` when a new browser needs to sign in.
- After an update that changes the database, the background start upgrades it (a backup is written first), like `serve.sh`.
  Set `PPOS_NO_AUTO_MIGRATE=1` (when you run `ppos autostart enable`) to refuse instead; it then stays stopped with a message in the log.
- `ppos stop` stops the service for real (no instant restart); it starts again at your next login or with `ppos`.
  `ppos update` stops it during the upgrade and starts it again, so the new version is running afterwards.
- If you move or delete the app folder, `ppos autostart status` says so and what to do (`enable` again from the new folder, or `disable`).
- `ppos uninstall --yes` turns it off. macOS and Windows are not supported yet: the command says so and changes nothing.
