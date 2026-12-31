"""`ppos` command-line interface: serve, status, stop, migrate, backup, restore, export, doctor."""

from __future__ import annotations

import argparse
import getpass
import gzip
import logging
import os
import shlex
import shutil
import signal
import sqlite3
import subprocess
import sys
import tarfile
import threading
import time
from contextlib import nullcontext
from pathlib import Path

from ppos import __version__
from ppos.infrastructure import migrations as mig
from ppos.infrastructure.api_token import load_or_create_token, token_path
from ppos.infrastructure.backup import (
    DB_REL,
    BackupError,
    LostDatabaseError,
    RunningServer,
    app_is_running,
    create_backup,
    ended,
    export_json,
    lost_database,
    plain_archive,
    read_manifest,
    recover_at_start,
    restore_backup,
    running_server,
    set_aside_folders,
    staging,
    undo_restore,
)
from ppos.infrastructure.backup_crypto import is_encrypted
from ppos.infrastructure.config import (
    REPO_ROOT,
    Settings,
    enforce_data_boundary,
    ensure_data_dir,
    old_data_dir_name_only,
)
from ppos.infrastructure.data_lock import DataBusyError, holder, holding
from ppos.infrastructure.data_lock import record as record_holder
from ppos.infrastructure.data_summary import data_summary
from ppos.infrastructure.db import connect
from ppos.infrastructure.disk_space import DiskSpace, shown_size
from ppos.infrastructure.request_log import follow, last_lines, request_log
from ppos.infrastructure.scratch import process_tag
from ppos.infrastructure.synced_folders import online_only, risk_lines, synced_risks
from ppos.infrastructure.updater import Updater, build_id, read_json
from ppos.shared.errors import PposError

PORT_TRIES = 20  # how far above the preferred port a free one is looked for
RESTART_WAIT = 30.0  # seconds an update's restart waits for the old process to let go
STOP_WAIT = 30.0
START_WAIT = 30.0  # for another start on this data folder to come up


def _interactive() -> bool:
    """A terminal is attached (sys.stdin is None under pythonw / some services on Windows)."""
    return sys.stdin is not None and sys.stdin.isatty()


def _plain_settings(args: argparse.Namespace) -> Settings:
    if getattr(args, "data_dir", None):
        return Settings(local_data_dir=Path(args.data_dir))
    return Settings()


def _settings(args: argparse.Namespace) -> Settings:
    settings = _plain_settings(args)
    recovered = recover_at_start(
        settings, command=True
    )  # a crash mid-restore is finished or undone
    if recovered:
        print(
            f"note: an interrupted restore was resolved ({recovered['outcome']})", file=sys.stderr
        )
    return settings


def _other_data_dirs(settings: Settings) -> list[Path]:
    """Other places that look like a real workspace while the chosen one is still empty."""
    if settings.db_path.exists():
        return []
    candidates = [Path.home() / "PersonalProductivityData"]
    return [p for p in candidates if p.resolve() != settings.local_data_dir and (p / "db").exists()]


def announce_data_dir(settings: Settings) -> None:
    """Say which data folder is in use; shout when it is empty but another one has data."""
    print(f"data folder: {settings.local_data_dir}", file=sys.stderr)
    for other in _other_data_dirs(settings):
        print(
            "WARNING: this data folder has no database yet, but another one does:\n"
            f"  {other}\n"
            "  If your data seems to be missing, you probably started ppos from a different\n"
            "  setup. Pass --data-dir, or set PPOS_LOCAL_DATA_DIR (in the .env file next to the\n"
            "  app, or in ~/.config/ppos/.env).",
            file=sys.stderr,
        )


def _server_file(settings: Settings) -> Path:
    return settings.local_data_dir / "config" / "server.json"


def _port_free(host: str, port: int) -> bool:
    """Could a server listen on host:port right now? (Checked before anything else starts.)"""
    import socket

    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    with socket.socket(family, socket.SOCK_STREAM) as s:
        if os.name != "nt":  # as uvicorn does; on Windows this option would allow a second owner
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind((host, port))
        except OSError:
            return False
    return True


def _pick_port(host: str, preferred: int) -> int | None:
    """``preferred``, else the next free one above it: the same answer every time while the same
    programs run, so that the app's address stays what the browser knows."""
    for port in range(preferred, min(preferred + PORT_TRIES, 65535) + 1):
        if _port_free(host, port):
            return port
    return None


def _host_problem(host: str) -> str | None:
    """Why nothing at all can listen on this address (no port would help)."""
    import socket

    try:
        with socket.socket(socket.AF_INET6 if ":" in host else socket.AF_INET) as s:
            s.bind((host, 0))
    except OSError as exc:
        return f"cannot listen on {host}: {exc.strerror or exc}"
    return None


def _address(host: str, port: int) -> str:
    near = {"0.0.0.0": "127.0.0.1", "::": "::1"}.get(host, host)  # noqa: S104 - comparing
    return f"http://{f'[{near}]' if ':' in near else near}:{port}/"


def _quoted(path: Path) -> str:
    return f'"{path}"' if os.name == "nt" else shlex.quote(str(path))


def _command(settings: Settings, what: str) -> str:
    """The command to type for this data folder (commands/ppos.sh says that it is `ppos`)."""
    words = [os.environ.get("PPOS_COMMAND") or _self_command()]
    if settings.local_data_dir != (Path.home() / "PersonalProductivityData").resolve():
        words += ["--data-dir", _quoted(settings.local_data_dir)]
    return " ".join([*words, what])


def _shown_version(version: object, build: object) -> str:
    if not version:
        return "unknown (started by an earlier version)"
    return f"{version} ({build})" if build else str(version)


def _data_layout(settings: Settings) -> int:
    """The newest migration the database has (0: no database, or it cannot be read)."""
    if not settings.db_path.is_file():
        return 0
    try:
        conn = sqlite3.connect(f"{settings.db_path.as_uri()}?mode=ro", uri=True, timeout=2)
        try:
            row = conn.execute("SELECT max(version) FROM schema_migrations").fetchone()
        finally:
            conn.close()
    except sqlite3.Error:
        return 0
    return int(row[0] or 0)


def _unfit(settings: Settings, running: RunningServer) -> str | None:
    """Why the server that runs is not one to simply open."""
    if not running.answers:
        return "it does not answer"
    info, build = running.info, build_id(REPO_ROOT)
    if (info.get("version"), info.get("build", "")) != (__version__, build):
        theirs = _shown_version(info.get("version"), info.get("build"))
        return f"it is another version: {theirs}, not {_shown_version(__version__, build)}"
    have, knows = _data_layout(settings), info.get("schema")
    if have and have != knows:
        return f"it cannot serve this data (the data has layout {have}, it knows {knows})"
    return None


def _already_running(args: argparse.Namespace, settings: Settings) -> int | None:
    """The app runs with this data folder: never a second server. Say where, sign the browser in
    there as a normal start does. None: it does not run."""
    running = running_server(settings)
    end = time.monotonic() + START_WAIT
    while running and not running.answers and holder(settings.local_data_dir) is not None:
        if time.monotonic() > end:  # it is starting, stopping or hung
            break
        time.sleep(0.2)
        running = running_server(settings)
    if running is None:
        return None
    from ppos.infrastructure.pairing import new_pairing_code
    from ppos_api.security import is_loopback, pairing_urls

    address, stop = _address(running.host, running.port), _command(settings, "stop")
    if problem := _unfit(settings, running):
        print(
            f"error: Personal OS is already running with this data folder, at {address}, but "
            f"{problem}.\n  Stop it, then start again: {stop}",
            file=sys.stderr,
        )
        return 1
    print(
        f"Personal OS is already running with this data folder, at {address}\n"
        f"  (to stop it: {stop})",
        file=sys.stderr,
    )
    want = args.open if args.open is not None else (is_loopback(running.host) and _interactive())
    watched = sys.stderr is not None and sys.stderr.isatty()
    links: list[str] = []
    if settings.require_pairing and (want or (not is_loopback(running.host) and watched)):
        links = pairing_urls(running.host, running.port, new_pairing_code(settings))
    if links and watched:
        shown = "\n".join(f"  {u}" for u in links)
        print(f"one-time pairing link:\n{shown}", file=sys.stderr)
    elif settings.require_pairing and not links:
        print("pair a browser with `ppos pair` (it prints a one-time link).", file=sys.stderr)
    if want:
        import webbrowser

        webbrowser.open(links[0] if links else address)
    return 0


def _held_by_another(args: argparse.Namespace, settings: Settings) -> int:
    """Another process holds the data folder: wait for its server to come up, or for it to end."""
    end = time.monotonic() + START_WAIT
    while holder(settings.local_data_dir) is not None and time.monotonic() < end:
        running = running_server(settings)
        if running and running.answers:
            break
        time.sleep(0.2)
    if (code := _already_running(args, settings)) is not None:
        return code
    print(
        f"error: another ppos command is at work in {settings.local_data_dir}, so Personal OS was "
        "not started. Try again when it has ended.",
        file=sys.stderr,
    )
    return 1


def _update_restarts_on(settings: Settings, port: int) -> bool:
    """Is this the start that ends an update from Settings? The open page waits on that port, so
    no other will do. (Told from the job's own files, so a job of an earlier version counts.)"""
    job = read_json(settings.local_data_dir / "cache" / "update" / "job.json")
    return job.get("port") == port and Updater(REPO_ROOT, settings.local_data_dir).busy()


def cmd_serve(args: argparse.Namespace) -> int:
    settings = _plain_settings(args)
    host, port = args.host or settings.host, args.port or settings.port
    if not 0 < port <= 65535:
        print(f"error: {port} is not a port number (1 to 65535)", file=sys.stderr)
        return 1
    restart = _update_restarts_on(settings, port)
    if restart:
        end = time.monotonic() + RESTART_WAIT
        while time.monotonic() < end and (running_server(settings) or not _port_free(host, port)):
            time.sleep(0.2)
    # before anything is started, recovered or written: the one that runs is left alone
    if (code := _already_running(args, settings)) is not None:
        return code
    settings = _settings(args)  # before the lock: an interrupted restore may move the folder
    announce_data_dir(settings)
    enforce_data_boundary(settings)
    try:
        with holding(settings.local_data_dir, "serve"):
            return _serve(args, settings, host, port, restart)
    except DataBusyError:
        return _held_by_another(args, settings)


def _upgrade_before_start(settings: Settings) -> bool:
    """Bring the database up to this version, after a backup, all or nothing. False: the app must
    not start, and why was said. The data folder is held by this process."""
    if not settings.db_path.is_file() or lost_database(settings):
        return True  # a new one is made, or what is wrong is said, as the app opens it
    ensure_data_dir(settings)
    conn = connect(settings.db_path)
    try:
        migrations = mig.discover(settings.migrations_dir)
        todo = mig.pending(conn, migrations)
        if not todo or mig.is_empty_database(conn):
            return True
        if os.environ.get("PPOS_NO_AUTO_MIGRATE") == "1":
            print(
                f"error: the database is from an older version ({len(todo)} pending migration(s)) "
                "and PPOS_NO_AUTO_MIGRATE=1, so Personal OS was not started. Run: "
                f"{_command(settings, 'migrate up')}",
                file=sys.stderr,
            )
            return False
        print(
            f"upgrading the database ({len(todo)} migration(s)); a backup is written first",
            file=sys.stderr,
        )
        try:
            backup = create_backup(settings, label="pre-migrate-up")
        except (PposError, OSError, sqlite3.Error) as exc:
            print(
                f"error: the backup before the upgrade failed ({exc}), so nothing was upgraded "
                "and Personal OS was not started. Your data is as it was.",
                file=sys.stderr,
            )
            return False
        print(f"backup written: {backup.path}", file=sys.stderr)
        try:
            mig.upgrade(conn, migrations, at_once=True)
        except Exception as exc:
            print(
                f"error: the database could not be upgraded ({exc}), so Personal OS was not "
                f"started. Your data is as it was. The backup from just before is {backup.path}",
                file=sys.stderr,
            )
            return False
        print("database upgraded", file=sys.stderr)
        return True
    finally:
        conn.close()


def _serve(
    args: argparse.Namespace, settings: Settings, host: str, port: int, restart: bool
) -> int:
    """Start the server; the data folder is ours."""
    import copy
    import json

    import uvicorn
    from uvicorn.config import LOGGING_CONFIG

    from ppos.infrastructure.pairing import new_pairing_code
    from ppos.infrastructure.updater import finish_go_back
    from ppos_api.main import create_app
    from ppos_api.security import is_loopback, pairing_urls

    # an earlier version takes no lock: look once more before anything is changed
    if (code := _already_running(args, settings)) is not None:
        return code
    if restart and not _port_free(host, port):
        print(
            f"error: port {port} is still in use, so the update could not start Personal OS at "
            f"the same address. Stop what uses it, then: {_command(settings, 'serve')}",
            file=sys.stderr,
        )
        return 1
    if said := finish_go_back(REPO_ROOT, settings.local_data_dir):  # an update that was cut off
        print(f"WARNING: {said}", file=sys.stderr)
    if not _upgrade_before_start(settings):
        return 1
    if problem := _host_problem(host):
        print(f"error: {problem}", file=sys.stderr)
        return 1
    free = _pick_port(host, port)
    if free is None:
        print(
            f"error: no free port from {port} to {min(port + PORT_TRIES, 65535)} (other programs "
            f"use them). Start it with another one: {_command(settings, 'serve --port <number>')}",
            file=sys.stderr,
        )
        return 1
    if free != port:
        print(
            f"Port {port} is used by another program, so Personal OS runs on {free}",
            file=sys.stderr,
        )
        port = free
    # the bound address, not the Host header, decides whether the page gets its cookie
    settings.host = host
    settings.port = port
    app = create_app(settings)
    app.state.served_by_cli = True  # so it can be restarted the same way after an update
    # the browser opens by itself on a normal desktop start (a terminal, a loopback server);
    # --open / --no-open decide
    want = args.open if args.open is not None else (is_loopback(host) and _interactive())
    # A live pairing code is shown only to someone who is looking (a terminal): never written to a
    # service log or a container log, nor made for `--no-open`. `ppos pair` makes one on demand.
    watched = sys.stderr is not None and sys.stderr.isatty()
    links: list[str] = []
    if settings.require_pairing and (want or (not is_loopback(host) and watched)):
        links = pairing_urls(host, port, new_pairing_code(settings))  # one-time, ten minutes
    open_url = links[0] if links else f"http://{host if is_loopback(host) else '127.0.0.1'}:{port}/"
    for warning in settings.trust_warnings():
        print(f"WARNING: {warning}", file=sys.stderr)
    for risk in synced_risks(settings):
        print(f"WARNING: {risk.message} `ppos doctor` shows the way out.", file=sys.stderr)
    if low := DiskSpace(settings).low():
        print(f"WARNING: {low}", file=sys.stderr)
    if not is_loopback(host):
        shown = "\n".join(f"  {u}" for u in links) if links else "  (run `ppos pair` for a link)"
        print(
            f"WARNING: listening on {host}, so other machines can reach this port (no TLS).\n"
            "  Use it only on a network you trust. Open ONE of these one-time pairing links in\n"
            "  each browser that should use the app (each works once, for ten minutes;\n"
            "  `ppos pair` makes a new one, `ppos pair --list` / `--revoke <id>` manage the\n"
            "  paired browsers). Names other than IP addresses must be listed in\n"
            f"  PPOS_ALLOWED_HOSTS:\n{shown}",
            file=sys.stderr,
        )
    elif links and watched:
        print(
            f"opening your browser with a one-time pairing link:\n  {open_url}",
            file=sys.stderr,
        )
    elif settings.require_pairing:
        print("pair a browser with `ppos pair` (it prints a one-time link).", file=sys.stderr)
    if want:
        import threading
        import webbrowser

        threading.Timer(1.5, webbrowser.open, args=(open_url,)).start()
    log_config = copy.deepcopy(LOGGING_CONFIG)
    log_config["filters"] = {
        "mask_pair": {"()": "ppos_api.security.MaskPairingCodes"},
        "mask_vault": {"()": "ppos_api.routes.secrets_vault.MaskVaultRequests"},
    }
    masks = ["mask_pair", "mask_vault"]
    if not args.verbose:  # the terminal shows what failed; the file has every request
        log_config["filters"]["failed_only"] = {"()": "ppos.infrastructure.request_log.FailedOnly"}
    log_config["handlers"]["access"]["filters"] = [
        *masks,
        *(() if args.verbose else ["failed_only"]),
    ]
    log_config["filters"]["path_only"] = {"()": "ppos_api.security.PathOnly"}
    log_config["formatters"]["file"] = {"format": "%(asctime)s %(message)s"}
    log_config["handlers"]["requests"] = {
        "class": "ppos.infrastructure.request_log.RequestFile",
        "path": str(request_log(settings.local_data_dir)),
        "formatter": "file",
        "filters": [*masks, "path_only"],
    }
    log_config["loggers"]["uvicorn.access"]["handlers"] = ["access", "requests"]
    if not args.verbose:
        print(
            "Only failed requests are shown here. All of them: "
            f"{_command(settings, 'logs')} (or start with --verbose)",
            file=sys.stderr,
        )
    info = _server_file(settings)
    about = {"host": host, "port": port, "pid": os.getpid(), "what": "serve"} | {
        "process": process_tag(os.getpid()),
        "version": __version__,
        "build": build_id(REPO_ROOT),
        "checkout": str(REPO_ROOT),
        "data": str(settings.local_data_dir.resolve()),
        "schema": max((m.version for m in mig.discover(settings.migrations_dir)), default=0),
    }
    record_holder(settings.local_data_dir, about)
    try:
        info.parent.mkdir(parents=True, exist_ok=True)
        info.write_text(json.dumps(about), encoding="utf-8")
    except OSError:
        pass
    try:
        uvicorn.run(
            app, host=host, port=port, log_level=settings.log_level.lower(), log_config=log_config
        )
    finally:
        # only the file this process wrote: a failed second start must not erase the running one's
        try:
            if json.loads(info.read_text(encoding="utf-8")).get("pid") == os.getpid():
                info.unlink(missing_ok=True)
        except (OSError, ValueError, AttributeError):
            pass
    return 0


def _self_command() -> str:
    """How to run this program again: `ppos` on the PATH, else the running interpreter (a venv)."""
    if shutil.which("ppos"):
        return "ppos"
    return f"{shlex.quote(sys.executable)} -m ppos.cli"


def cmd_status(args: argparse.Namespace) -> int:
    settings = _plain_settings(args)
    running = running_server(settings)
    if running is None:
        held = holder(settings.local_data_dir)
        if held is not None and held.get("what") == "serve":
            print(f"Personal OS is starting\n  data folder: {settings.local_data_dir}")
            return 0
        print("Personal OS is not running")
        print(f"  data folder: {settings.local_data_dir}")
        print(f"  version:     {_shown_version(__version__, build_id(REPO_ROOT))}")
        return 1
    print(f"Personal OS is running{'' if running.answers else ', but does not answer'}")
    print(f"  address:     {_address(running.host, running.port)}")
    print(f"  data folder: {settings.local_data_dir}")
    print(
        f"  version:     {_shown_version(running.info.get('version'), running.info.get('build'))}"
    )
    return 0


def _is_ppos_serve(pid: int) -> bool:
    """Is that process, by its command line, a `ppos serve`? Nothing else is ever stopped."""
    try:
        words = Path(f"/proc/{pid}/cmdline").read_bytes().decode(errors="replace").split("\0")
    except OSError:  # macOS has no /proc
        try:
            words = subprocess.run(  # noqa: S603 - fixed arguments
                ["ps", "-o", "command=", "-p", str(pid)],  # noqa: S607
                capture_output=True,
                text=True,
                check=False,
            ).stdout.split()
        except OSError:
            return False
    return "serve" in words and any("ppos" in w for w in words[:4])


def cmd_logs(args: argparse.Namespace) -> int:
    """The requests of this data folder's server: scrollable in a terminal, or as they come."""
    path = request_log(_plain_settings(args).local_data_dir)
    lines = last_lines(path, args.lines)
    if args.follow:
        print("\n".join(lines[-20:]) or "(nothing yet)", flush=True)
        try:
            for line in follow(path, threading.Event()):
                print(line, flush=True)
        except KeyboardInterrupt:
            pass
        return 0
    if not lines:
        print(f"no requests are recorded yet in {path}")
        return 0
    text = "\n".join(lines) + "\n"
    less = shutil.which("less")
    if less and sys.stdout.isatty():  # opens at the newest line; q leaves
        subprocess.run([less, "+G", "-S"], input=text, text=True, check=False)  # noqa: S603
    else:
        print(text, end="")
    return 0


def cmd_stop(args: argparse.Namespace) -> int:
    """Stop the server of this data folder, wherever it listens."""
    settings = _plain_settings(args)
    running = running_server(settings)
    if running is None:
        held = holder(settings.local_data_dir)
        if held is not None and held.get("what") == "serve":
            print("error: Personal OS is still starting. Try again in a moment.", file=sys.stderr)
            return 1
        print(f"Personal OS is not running with {settings.local_data_dir}")
        return 0
    problem = ""
    if os.name != "posix":
        problem = "stopping it from here works on Linux and macOS: press Ctrl+C in its window"
    elif not _is_ppos_serve(running.pid):
        problem = (
            f"the record in {settings.local_data_dir} names process {running.pid}, which does not "
            "look like Personal OS, so it was left alone"
        )
    else:
        try:
            os.kill(running.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        except PermissionError:
            problem = f"Personal OS (process {running.pid}) belongs to another user"
        end = time.monotonic() + STOP_WAIT
        while not problem and not ended(running.pid):
            if time.monotonic() > end:
                problem = (
                    f"Personal OS (process {running.pid}) did not stop. Try again, or end it "
                    f"with: kill -9 {running.pid}"
                )
            time.sleep(0.1)
    if problem:
        print(f"error: {problem}", file=sys.stderr)
        return 1
    print(f"stopped Personal OS at {_address(running.host, running.port)}")
    return 0


def cmd_migrate(args: argparse.Namespace) -> int:
    settings = _settings(args)
    if args.action == "status":
        return _migrate(args, settings)
    running = (
        f"Personal OS is running with {settings.local_data_dir}. Stop it first: "
        f"{_command(settings, 'stop')}\nThen run the command again. Nothing was changed."
    )
    enforce_data_boundary(settings)
    try:
        with holding(settings.local_data_dir, "migrate"):
            if app_is_running(settings):
                raise PposError(running)
            return _migrate(args, settings)
    except DataBusyError:
        raise PposError(running) from None


def _migrate(args: argparse.Namespace, settings: Settings) -> int:
    ensure_data_dir(settings)
    lost = lost_database(settings)
    if lost:  # opening it would make an empty one
        raise LostDatabaseError(lost)
    migrations = mig.discover(settings.migrations_dir)
    conn = connect(settings.db_path)
    try:
        todo = mig.pending(conn, migrations)
        current = mig.current_version(conn)
        if args.action == "status":
            print(f"database: {settings.db_path}")
            print(f"current schema version: {current}")
            for m in migrations:
                state = "pending" if m in todo else "applied"
                print(f"  {m.version:04d}_{m.name}: {state}")
            return 0
        if args.action == "down" and (n := _board_versions_going(conn, args.steps)):
            print(f"this removes all earlier versions of all boards: {n}. The boards stay.")
        if args.action == "down" and not args.yes:
            print("refusing to downgrade without --yes (downgrades can drop data)")
            return 2  # before any backup is written
        needs_change = bool(todo) if args.action == "up" else current > 0
        if needs_change and not mig.is_empty_database(conn) and not args.no_backup:
            info = create_backup(settings, label=f"pre-migrate-{args.action}")
            print(f"backup written: {info.path}")
        if args.action == "up":
            ran = mig.upgrade(conn, migrations, target=args.target)
            print(f"applied: {ran or 'nothing to do'}")
        else:
            ran = mig.downgrade(conn, migrations, steps=args.steps)
            print(f"reverted: {ran or 'nothing to do'}")
    finally:
        conn.close()
    return 0


def _board_versions_going(conn: sqlite3.Connection, steps: int) -> int:
    """How many earlier versions of boards this downgrade would take along."""
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE name = 'board_versions'").fetchone():
        return 0
    going = conn.execute(
        "SELECT name FROM (SELECT name FROM schema_migrations ORDER BY version DESC LIMIT ?)"
        " WHERE name = 'board_versions'",
        (max(steps, 0),),
    ).fetchone()
    return int(conn.execute("SELECT count(*) FROM board_versions").fetchone()[0]) if going else 0


def _passphrase(confirm: bool, file: str | None = None) -> str:
    """--passphrase-file, else PPOS_BACKUP_PASSPHRASE, else ask (twice to create)."""
    if file:
        try:
            value = Path(file).read_text(encoding="utf-8").rstrip("\r\n")
        except OSError as exc:
            raise SystemExit(f"error: cannot read the passphrase file {file}: {exc}") from exc
        if not value:
            raise SystemExit(f"error: the passphrase file {file} is empty")
        return value
    env = os.environ.get("PPOS_BACKUP_PASSPHRASE")
    if env:
        return env
    if not _interactive():
        raise SystemExit(
            "error: this backup needs a passphrase and there is no terminal to ask for it — "
            "pass --passphrase-file <file> or set PPOS_BACKUP_PASSPHRASE"
        )
    first = getpass.getpass("Backup passphrase: ")
    if confirm and getpass.getpass("Repeat passphrase: ") != first:
        raise SystemExit("passphrases do not match")
    return first


def cmd_backup(args: argparse.Namespace) -> int:
    passphrase = _passphrase(confirm=True, file=args.passphrase_file) if args.encrypt else None
    settings = _settings(args)
    announce_data_dir(settings)
    info = create_backup(settings, label=args.label,
                         dest_dir=Path(args.dest) if args.dest else None,
                         passphrase=passphrase)  # fmt: skip
    print(f"backup written: {info.path} ({info.files} files, schema v{info.schema_version})")
    return 0


def cmd_restore(args: argparse.Namespace) -> int:
    if bool(args.archive) == args.undo:
        print("error: name a backup file, or --undo alone", file=sys.stderr)
        return 2
    settings = _settings(args)
    enforce_data_boundary(settings)
    root = settings.local_data_dir
    try:  # a folder that is not there is not made: an undo moves one into its place
        with holding(root, "restore") if root.is_dir() else nullcontext():
            return _restore_undo(args, settings) if args.undo else _restore(args, settings)
    except DataBusyError:
        _refuse_if_running(settings)
        raise


def _restore(args: argparse.Namespace, settings: Settings) -> int:
    archive = Path(args.archive).resolve()
    if not archive.is_file():
        print(f"error: no such backup file: {archive}", file=sys.stderr)
        return 1
    _refuse_if_running(settings)
    if online_only(archive.stat()):
        print(f"{archive.name} is only online: it is downloaded first, which can take a while.")
    notes: list[str] = []
    try:
        passphrase = (
            _passphrase(confirm=False, file=args.passphrase_file) if is_encrypted(archive) else None
        )
        with plain_archive(archive, passphrase, settings) as plain:  # unpacked once
            manifest = read_manifest(plain)
            print(
                f"restoring backup from {manifest['created_at']} "
                f"(schema v{manifest['schema_version']})"
            )
            replacing = settings.db_path.exists()
            _show("The data in", settings.local_data_dir, data_summary(settings.db_path))
            with staging(settings, "look") as tmp, tarfile.open(plain, "r:gz") as tar:
                if DB_REL in manifest["files"] and (member := tar.extractfile(DB_REL)):
                    with (tmp / "ppos.sqlite3").open("wb") as out:
                        shutil.copyfileobj(member, out)
                _show("The backup", archive, data_summary(tmp / "ppos.sqlite3"))
            if replacing:
                print("What is there now is set aside, not deleted.")
                if not args.force and not _confirmed("Type yes to replace it: "):
                    return 1
            _refuse_if_running(settings)  # it may have been started while the question waited
            aside = restore_backup(
                settings,
                plain,
                force=args.force or replacing,
                before_swap=lambda: _refuse_if_running(settings),
                notes=notes,
            )
    except (tarfile.TarError, gzip.BadGzipFile, EOFError, KeyError, ValueError, OSError) as exc:
        print(f"error: {archive} is not a usable Personal OS backup ({exc})", file=sys.stderr)
        return 1
    if aside:
        print(f"previous data moved to {aside}")
    print(f"restored into {settings.local_data_dir}")
    for note in notes:
        print(note)
    if aside:
        print(f"To undo this restore: {_undo_command(settings)}")
    return 0


def _restore_undo(args: argparse.Namespace, settings: Settings) -> int:
    _refuse_if_running(settings)
    ours, theirs = set_aside_folders(settings)
    if ours:
        folder = ours[0]
    elif theirs and not args.force:
        folder = theirs[0]
    elif theirs:
        print(
            "error: the only set-aside folders have names of your own, and --force does not rename "
            f"those: {', '.join(map(str, theirs))}. Run it without --force and answer yes. "
            "Nothing was changed.",
            file=sys.stderr,
        )
        return 1
    else:
        print(
            f"error: nothing to undo: there is no set-aside folder of {settings.local_data_dir}. "
            "Backups are listed in Settings → Backup & Data.",
            file=sys.stderr,
        )
        return 1
    _show("The data in", settings.local_data_dir, data_summary(settings.db_path))
    _show("is replaced by the set-aside folder", folder, data_summary(folder / DB_REL))
    print("Nothing is deleted: what is there now is set aside in its turn.")
    if not args.force and not _confirmed("Type yes to swap them: "):
        return 1
    _refuse_if_running(settings)
    notes: list[str] = []
    aside = undo_restore(settings, folder, notes)
    print(f"{settings.local_data_dir} now holds the data that was in {folder}")
    if aside:
        print(f"the data from just before is in {aside}")
    for note in notes:
        print(note)
    print("Older set-aside folders are listed in Settings → Backup & Data.")
    if aside:
        print(f"To swap back again: {_undo_command(settings)}")
    return 0


def _show(label: str, path: Path, lines: list[str]) -> None:
    print(f"{label}:\n  {path}")
    for line in lines:
        print(f"    {line}")


def _confirmed(question: str) -> bool:
    if not _interactive():
        print(
            "error: there is nobody to ask: run it in a terminal, or add --force. "
            "Nothing was changed.",
            file=sys.stderr,
        )
        return False
    try:
        answer = input(question)
    except EOFError:
        answer = ""
    if answer.strip().lower() != "yes":
        print("nothing was changed")
        return False
    return True


def _refuse_if_running(settings: Settings) -> None:
    if app_is_running(settings):
        raise BackupError(
            f"Personal OS is running with {settings.local_data_dir}. Stop it first (Ctrl+C in its "
            "terminal, or stop its service), then run the command again. Nothing was changed."
        )


def _undo_command(settings: Settings) -> str:
    path = str(settings.local_data_dir)
    quoted = f'"{path}"' if os.name == "nt" else shlex.quote(path)
    return f"{_self_command()} --data-dir {quoted} restore --undo"


def cmd_export(args: argparse.Namespace) -> int:
    path = export_json(_settings(args), Path(args.dest) if args.dest else None)
    print(f"export written: {path}")
    print(
        "It can be read by anyone who gets the file. What you locked is in it encrypted, with the "
        "lock's encrypted keys: only your lock password protects it there."
    )
    return 0


def cmd_demo(args: argparse.Namespace) -> int:
    """Made-up data into the demo folder. PPOS_LOCAL_DATA_DIR names your own data and does not
    count: only --data-dir does, and then only for a folder that is empty or already a demo."""
    from ppos.bootstrap import build_container
    from ppos.demo import DEMO_MARKER, seed_demo

    if not args.data_dir:
        args = argparse.Namespace(**vars(args))
        args.data_dir = str(Path.home() / "PersonalProductivityDemo")
        explicit = False
    else:
        explicit = True
    settings = _plain_settings(args)
    root = settings.local_data_dir
    run_it = f"run it with: ppos --data-dir {_quoted(root)} serve"
    if (root / DEMO_MARKER).is_file():
        print(f"demo workspace is ready already in {root}\n{run_it}")
        return 0
    if explicit and lost_database(settings):  # say what is wrong with it, not that it is full
        raise LostDatabaseError(lost_database(settings) or "")
    if explicit and root.exists() and any(root.iterdir()):
        print(
            f"error: {root} is not empty and not a demo, so no demo data was put in it. Nothing "
            "was changed. Name an empty folder, or leave --data-dir out.",
            file=sys.stderr,
        )
        return 1
    settings = _settings(args)
    enforce_data_boundary(settings)
    try:
        with holding(root, "demo"):
            _refuse_if_running(settings)
            counts = seed_demo(build_container(settings))
    except DataBusyError:
        _refuse_if_running(settings)
        raise
    print(f"demo workspace ready in {root}: {counts}\n{run_it}")
    return 0


def cmd_doctor(args: argparse.Namespace) -> int:
    settings = _settings(args)
    if args.report:
        from ppos.infrastructure.diagnostics import write_report

        enforce_data_boundary(settings)
        path = write_report(settings, Path(args.out) if args.out else None)
        print(f"diagnostics written: {path}")
        print("It lists versions, settings and row counts only — no note, task or board text.")
        print("Read it, then attach it to your support request (see SECURITY.md).")
        return 0
    print(f"ppos {__version__}")
    print(f"repository:     {REPO_ROOT}")
    print(f"PPOS_LOCAL_DATA_DIR: {settings.local_data_dir}")
    announce_data_dir(settings)
    enforce_data_boundary(settings)
    print("data boundary:  OK (data dir is outside the repository)")
    disk = DiskSpace(settings)
    if full := disk.full():
        print(f"disk space:     FULL. {full}")
        print("database:       not checked: opening it needs some free space")
        return 1
    if (free := disk.free()) is not None:
        low = disk.low()
        print(f"disk space:     {f'LOW. {low}' if low else f'{shown_size(free)} free'}")
    lost = lost_database(settings)
    if lost:
        print(f"database:       PROBLEM. {lost}")
    elif settings.db_path.exists():
        conn = connect(settings.db_path)
        try:
            todo = mig.pending(conn, mig.discover(settings.migrations_dir))
            print(f"schema:         v{mig.current_version(conn)}, {len(todo)} pending")
            if todo and not mig.is_empty_database(conn):
                where = (
                    f"--data-dir {shlex.quote(str(settings.local_data_dir))} "
                    if args.data_dir
                    else ""
                )
                print(
                    "NEXT STEP:      this data is from an older version. `ppos serve` upgrades it "
                    "when it starts (a backup is written first). To do it now: "
                    f"`{_self_command()} {where}migrate up`."
                )
            ok = conn.execute("PRAGMA integrity_check").fetchone()[0]
            print(f"integrity:      {ok}")
        finally:
            conn.close()
    else:
        print("database:       not created yet (run `ppos serve` or `ppos migrate up`)")
    if not settings.auth:
        print("API access:     UNPROTECTED (PPOS_AUTH=false) — use only for debugging")
    elif settings.api_token:
        print("API access:     token from PPOS_API_TOKEN")
    else:
        path = token_path(settings)
        mode = oct(path.stat().st_mode & 0o777) if path.exists() else "not created yet"
        print(f"API access:     token file {path} ({mode})")
    print(f"paired browsers: {_paired_count(settings)}")
    for warning in settings.trust_warnings():
        print(f"WARNING:        {warning}")
    for risk in synced_risks(settings):
        print("WARNING:        " + "\n".join(risk_lines(risk)))
    return 0


def _paired_count(settings: Settings) -> int:
    from ppos.infrastructure.pairing import Devices

    return Devices(settings).count()


def cmd_pair(args: argparse.Namespace) -> int:
    """Print a one-time link that signs a browser in; list and revoke paired browsers."""
    from ppos.infrastructure.pairing import Devices, new_pairing_code, reset_pairing
    from ppos_api.security import pairing_urls

    settings = _settings(args)
    enforce_data_boundary(settings)
    devices = Devices(settings)
    if args.reset:
        reset_pairing(settings)
        print(
            "pairing reset: every paired browser (and its bind secret) is signed out and "
            "unused links stop working."
        )
    if args.revoke:
        if not devices.revoke(args.revoke):
            print(
                f"error: no paired browser has the id {args.revoke} (see `ppos pair --list`)",
                file=sys.stderr,
            )
            return 1
        print(f"signed out the browser {args.revoke}")
        return 0
    if args.list:
        rows = devices.entries()
        if not rows:
            print("no browsers are paired")
        for r in rows:
            seen = r["last_seen"] or "never"
            note = "" if r["bound"] == "yes" else "  [not confirmed: re-pair or confirm in the app]"
            print(
                f"  {r['id']}  paired {r['paired_at']}  last seen {seen}  "
                f"{r['label'] or '(unnamed browser)'}{note}"
            )
        print("sign one out with `ppos pair --revoke <id>`, all with `ppos pair --reset`")
        return 0
    running = running_server(settings)
    host = args.host or (running.host if running else settings.host)
    port = args.port or (running.port if running else settings.port)
    code = new_pairing_code(settings, label=args.label or "")
    print(f"browsers paired so far: {devices.count()}")
    if devices.full():
        print(
            "warning: the limit of paired browsers is reached, so a new browser cannot be paired "
            "until you sign one out (`ppos pair --list`, then `--revoke <id>`)",
            file=sys.stderr,
        )
    print(
        "open this link once, in the browser you want to sign in (it works once, for 10 minutes):"
    )
    for url in pairing_urls(host, port, code, args.base_url):
        print(f"  {url}")
    return 0


def cmd_uninstall(args: argparse.Namespace) -> int:
    """Remove what the installer added (never your data folder)."""
    import shutil

    from ppos.infrastructure.config import user_config_dir

    settings = _settings(args)
    venv = REPO_ROOT / ".venv"
    targets = [p for p in (REPO_ROOT / ".env", user_config_dir() / ".env") if p.exists()]
    if venv.is_dir() and Path(sys.prefix).resolve() == venv.resolve():
        targets.append(venv)
    print("Uninstalling Personal OS")
    print(f"  your data stays where it is:  {settings.local_data_dir}")
    print("  (delete that folder yourself only if you no longer want your notes and tasks;")
    print("   make a backup first with `ppos backup`)")
    from ppos.infrastructure.backup import previous_copies

    for folder, size in previous_copies(settings):
        print(
            f"  a plaintext copy of data replaced by a restore is still at: {folder} "
            f"({size // 1024} KiB) — delete it yourself once you don't need it"
        )
    if not targets:
        print("  nothing to remove here (no .venv or .env found for this install)")
    for t in targets:
        print(f"  {'would remove' if not args.yes else 'removing'}: {t}")
    if not args.yes:
        print("Run `ppos uninstall --yes` to remove the items above.")
    else:
        for t in targets:
            if t.is_dir():
                shutil.rmtree(t, ignore_errors=True)
            else:
                t.unlink(missing_ok=True)
        if os.name == "nt":
            print("On Windows, close this window and delete the .venv folder if it is still there.")
    print(f"Finally, delete the program folder to finish: {REPO_ROOT}")
    print(
        "Also remove the app from your browser (Install Personal OS) and any autostart you added."
    )
    return 0


def cmd_vault(args: argparse.Namespace) -> int:
    if args.action == "set-aside":
        return _vault_set_aside(args)
    from ppos.cli_vault import cmd_vault_sync

    settings = _settings(args)
    enforce_data_boundary(settings)
    announce_data_dir(settings)
    return cmd_vault_sync(args, settings, interactive=_interactive())


def _vault_set_aside(args: argparse.Namespace) -> int:
    """The way out for somebody who forgot a new passphrase but knows an older one."""
    from ppos.infrastructure.vault_store import VaultStore

    settings = _settings(args)
    enforce_data_boundary(settings)
    announce_data_dir(settings)
    print(
        "This moves the current vault file to the previous versions. Nothing is deleted.\n"
        "Then the app asks which previous version to open. Each opens with the passphrase it was\n"
        "saved with; what was saved later is not in it.\n"
        "Do this only if you do not know the passphrase of the current file."
    )
    if not args.yes:
        if not _interactive():
            print("error: nobody to ask: run it in a terminal, or add --yes", file=sys.stderr)
            return 1
        if input("Set the current vault file aside? Type yes: ").strip().lower() != "yes":
            print("nothing was changed")
            return 1
    name = VaultStore(settings.local_data_dir).set_aside()
    print(f"Done. Nothing was deleted: the file is now {name}")
    print("Open the app, page Vault, and choose an older version. You can come back to this one.")
    return 0


def cmd_import(args: argparse.Namespace) -> int:
    from ppos.cli_import import cmd_import as run

    return run(args)


def cmd_token(args: argparse.Namespace) -> int:
    """Print the API token for scripts: curl -H "Authorization: Bearer $(ppos token)" …"""
    settings = _settings(args)
    enforce_data_boundary(settings)
    print(load_or_create_token(settings))
    return 0


def cmd_voice(args: argparse.Namespace) -> int:
    from ppos.cli_voice import cmd_voice as run

    return run(args)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="ppos", description=__doc__)
    parser.add_argument("-V", "--version", action="version", version=f"ppos {__version__}")
    parser.add_argument("--data-dir", help="override PPOS_LOCAL_DATA_DIR")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("serve", help="run the API (and built web UI)")
    p.add_argument("--host", help="address to listen on (default 127.0.0.1; 0.0.0.0 exposes it)")
    p.add_argument(
        "--port", type=int, help="preferred port (default 8765; the next free one is used)"
    )
    p.add_argument(
        "--open",
        action="store_true",
        default=None,
        help="open the app in your browser (the default when started from a terminal)",
    )
    p.add_argument("--no-open", dest="open", action="store_false", help="do not open a browser")
    p.add_argument(
        "--verbose", action="store_true", help="show every request here, not only failed ones"
    )
    p.set_defaults(func=cmd_serve)

    p = sub.add_parser("logs", help="show the requests of the app (scroll with the arrows, q ends)")
    p.add_argument("-f", "--follow", action="store_true", help="show new ones as they come")
    p.add_argument("-n", "--lines", type=int, default=5000, help="how many (default 5000)")
    p.set_defaults(func=cmd_logs)

    p = sub.add_parser("status", help="is the app running with this data folder, and where")
    p.set_defaults(func=cmd_status)

    p = sub.add_parser("stop", help="stop the app that runs with this data folder")
    p.set_defaults(func=cmd_stop)

    p = sub.add_parser("migrate", help="inspect or apply schema migrations")
    p.add_argument("action", choices=["status", "up", "down"])
    p.add_argument("--target", type=int, help="up: stop at this version")
    p.add_argument("--steps", type=int, default=1, help="down: number of migrations")
    p.add_argument("--yes", action="store_true", help="down: confirm")
    p.add_argument("--no-backup", action="store_true", help="skip the automatic backup")
    p.set_defaults(func=cmd_migrate)

    p = sub.add_parser("backup", help="write a verified backup archive")
    p.add_argument("--label", default="manual", help="short name added to the archive file name")
    p.add_argument("--dest", help="directory (default: PPOS_LOCAL_DATA_DIR/backups)")
    p.add_argument(
        "--encrypt",
        action="store_true",
        help="encrypt with a passphrase (asked, --passphrase-file or PPOS_BACKUP_PASSPHRASE)",
    )
    p.add_argument(
        "--passphrase-file",
        help="read the passphrase from this file (for scripts; no terminal needed)",
    )
    p.set_defaults(func=cmd_backup)

    p = sub.add_parser("restore", help="restore a backup archive")
    p.add_argument("archive", nargs="?", help="the backup file written by `ppos backup`")
    p.add_argument(
        "--undo",
        action="store_true",
        help="swap back to the newest set-aside folder of the last restore (nothing is deleted)",
    )
    p.add_argument(
        "--force", action="store_true", help="replace existing data (moved aside) without asking"
    )
    p.add_argument(
        "--passphrase-file",
        help="encrypted backup: read the passphrase from this file (no terminal needed)",
    )
    p.set_defaults(func=cmd_restore)

    p = sub.add_parser("export", help="export all data as JSON")
    p.add_argument("--dest", help="directory (default: PPOS_LOCAL_DATA_DIR/exports)")
    p.set_defaults(func=cmd_export)

    p = sub.add_parser("demo", help="create a synthetic showcase workspace (separate data dir)")
    p.set_defaults(func=cmd_demo)

    p = sub.add_parser("doctor", help="check configuration, data boundary and DB integrity")
    p.add_argument(
        "--report", action="store_true", help="write a redacted diagnostics file for support"
    )
    p.add_argument("--out", help="--report: file or folder to write to (default: exports/)")
    p.set_defaults(func=cmd_doctor)

    p = sub.add_parser("token", help="print the local API token (for scripts)")
    p.set_defaults(func=cmd_token)

    p = sub.add_parser("voice", help="set up speaking instead of typing (the speech model)")
    p.add_argument("action", choices=["install", "status", "remove"])
    p.add_argument(
        "--from",
        dest="source",
        metavar="FILE",
        help="install: for a computer without internet, the model archive (with silero_vad.onnx "
        "beside it) or a folder with both (and the two engine packages, if not installed)",
    )
    p.set_defaults(func=cmd_voice)

    p = sub.add_parser("uninstall", help="remove the installed environment (never your data)")
    p.add_argument("--yes", action="store_true", help="really remove (default: only list)")
    p.set_defaults(func=cmd_uninstall)

    p = sub.add_parser(
        "pair", help="print a one-time link that signs a browser in; list or revoke browsers"
    )
    p.add_argument(
        "--reset", action="store_true", help="sign out every paired browser and cancel unused links"
    )
    p.add_argument("--list", action="store_true", help="list the paired browsers")
    p.add_argument("--revoke", metavar="ID", help="sign one paired browser out (ids from --list)")
    p.add_argument(
        "--label", help='a name for the browser this link will sign in, e.g. "work laptop"'
    )
    p.add_argument("--base-url", help="address the browser uses, e.g. http://192.168.1.20:8765")
    p.add_argument("--host", help="address the server listens on (default from settings)")
    p.add_argument("--port", type=int, help="port (default from settings)")
    p.set_defaults(func=cmd_pair)

    p = sub.add_parser(
        "vault", help="the password vault: sync with a private Git repository, set-aside"
    )
    p.add_argument(
        "action",
        choices=["sync", "start-from", "check-sheet", "set-aside"],
        help="sync: the encrypted copy in a private Git repository. start-from: on a new computer, "
        "take over the vault from such a repository. check-sheet: does the passphrase on your "
        "recovery sheet open the vault? set-aside: move the current file to the previous versions, "
        "to open an older one (when only an older passphrase is known); nothing is deleted",
    )
    p.add_argument(
        "step",
        nargs="?",
        choices=["now", "status", "setup", "pause", "resume", "seen", "disconnect"],
        help="for sync (default: now)",
    )
    p.add_argument("--address", help="setup, start-from: the repository (default: asked)")
    p.add_argument(
        "--passphrase-file", help="read the vault's passphrase from this file (default: asked)"
    )
    p.add_argument("--yes", action="store_true", help="do not ask for a confirmation")
    p.add_argument(
        "--own-passphrase-ok",
        action="store_true",
        help="setup: yes, use a passphrase I made up, although Git keeps every version for ever",
    )
    p.set_defaults(func=cmd_vault)

    p = sub.add_parser(
        "import",
        help="check (dry run) or --apply files in the ppos-import format from another tool",
    )
    p.add_argument("files", nargs="*", metavar="FILE", help="import-01.json ... (one batch)")
    p.add_argument("--apply", action="store_true", help="really import (default: only check)")
    p.add_argument("--schema", action="store_true", help="print the JSON Schema of the format")
    p.add_argument("--example", action="store_true", help="print a small example file")
    p.set_defaults(func=cmd_import)
    return parser


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):  # Windows consoles may be cp1252: never crash on "—"
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    args = build_parser().parse_args(argv)
    if where := old_data_dir_name_only():
        print(
            f"error: only LOCAL_DATA_DIR is set ({where}), which Personal OS does not read: set "
            "PPOS_LOCAL_DATA_DIR instead. Nothing was done.",
            file=sys.stderr,
        )
        return 1
    try:
        return int(args.func(args))
    except PposError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    except OSError as exc:
        if _disk_full(args, exc):
            return 1
        raise
    except sqlite3.OperationalError as exc:
        if _disk_full(args, exc):
            return 1
        if "locked" not in str(exc):
            return _database_failed(exc)
        print(
            "error: the app is busy with the database just now (it may be cleaning it up after an "
            "update, which can take a minute). Nothing was changed. Try again in a moment.",
            file=sys.stderr,
        )
        return 1
    except sqlite3.DatabaseError as exc:  # no permission, damaged, not a file
        return _database_failed(exc)


def _disk_full(args: argparse.Namespace, exc: Exception) -> bool:
    """Say so when a full disk is the cause."""
    told = DiskSpace(_plain_settings(args)).failed(exc)
    if told is not None:
        print(f"error: {told}\nThen run the command again.", file=sys.stderr)
    return told is not None


def _database_failed(exc: sqlite3.DatabaseError) -> int:
    print(
        f"error: the database could not be used ({exc}). Check the permissions of the data "
        "folder. If the file is damaged, `ppos restore <file> --force` brings a backup back "
        "and moves the current data aside.",
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
