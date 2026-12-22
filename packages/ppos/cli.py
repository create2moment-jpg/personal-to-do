"""`ppos` command-line interface: serve, migrate, backup, restore, export, doctor."""

from __future__ import annotations

import argparse
import getpass
import gzip
import logging
import os
import shlex
import shutil
import sys
import tarfile
from collections.abc import Sequence
from pathlib import Path

from ppos import __version__
from ppos.infrastructure import migrations as mig
from ppos.infrastructure.api_token import load_or_create_token, token_path
from ppos.infrastructure.autostart import EXIT_NOT_RETRYABLE, Autostart
from ppos.infrastructure.backup import (
    create_backup,
    export_json,
    read_manifest,
    recover_interrupted_restore,
    restore_backup,
)
from ppos.infrastructure.backup_crypto import is_encrypted
from ppos.infrastructure.config import REPO_ROOT, Settings, enforce_data_boundary, ensure_data_dir
from ppos.infrastructure.db import connect
from ppos.shared.errors import PposError


def _interactive() -> bool:
    """A terminal is attached (sys.stdin is None under pythonw / some services on Windows)."""
    return sys.stdin is not None and sys.stdin.isatty()


def _settings(args: argparse.Namespace) -> Settings:
    settings = (
        Settings(local_data_dir=Path(args.data_dir))
        if getattr(args, "data_dir", None)
        else Settings()
    )
    recovered = recover_interrupted_restore(settings)  # a crash mid-restore is finished or undone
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


def _running_server(settings: Settings) -> tuple[str, int] | None:
    """Address of the `ppos serve` running on this data folder (so `ppos pair` links fit it)."""
    import json

    try:
        info = json.loads(_server_file(settings).read_text(encoding="utf-8"))
        os.kill(int(info["pid"]), 0)  # raises when that process is gone
        return str(info["host"]), int(info["port"])
    except (OSError, ValueError, KeyError, TypeError):
        return None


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


class _RotatingStream:
    """A text stream that appends to a size-limited log (about 1 MiB, three older files)."""

    def __init__(self, path: Path) -> None:
        from logging.handlers import RotatingFileHandler

        path.parent.mkdir(parents=True, exist_ok=True)
        if os.name != "nt":
            path.parent.chmod(0o700)
        self._handler = RotatingFileHandler(
            path, maxBytes=1024 * 1024, backupCount=3, encoding="utf-8"
        )
        self._handler.terminator = ""
        if os.name != "nt":
            path.chmod(0o600)
        self.encoding = "utf-8"

    def write(self, text: str) -> int:
        if text:
            self._handler.emit(logging.makeLogRecord({"msg": text}))
        return len(text)

    def flush(self) -> None:
        self._handler.flush()

    def isatty(self) -> bool:
        return False


def _log_to_file(path: Path) -> None:
    """Send everything the server prints (and uvicorn logs) to one size-limited file."""
    stream = _RotatingStream(path)
    sys.stdout = sys.stderr = stream


def _prepare_service(args: argparse.Namespace) -> int:
    """What ``commands/serve.sh`` does before serving, for a start nobody is watching: apply
    pending migrations (a backup is written first), unless PPOS_NO_AUTO_MIGRATE=1."""
    settings = _settings(args)
    ensure_data_dir(settings)
    conn = connect(settings.db_path)
    try:
        todo = mig.pending(conn, mig.discover(settings.migrations_dir))
    finally:
        conn.close()
    if not todo:
        return 0
    if os.environ.get("PPOS_NO_AUTO_MIGRATE") == "1":
        print(
            f"error: {len(todo)} pending database upgrade(s) and PPOS_NO_AUTO_MIGRATE=1 is set. "
            "Run `ppos migrate up` yourself, then `ppos`.",
            file=sys.stderr,
        )
        return EXIT_NOT_RETRYABLE
    print(f"upgrading the database ({len(todo)} migration(s)); a backup is written first")
    return cmd_migrate(
        argparse.Namespace(
            data_dir=args.data_dir, action="up", target=None, steps=1, yes=False, no_backup=False
        )
    )


def cmd_serve(args: argparse.Namespace) -> int:
    import copy
    import json

    import uvicorn
    from uvicorn.config import LOGGING_CONFIG

    from ppos.infrastructure.pairing import new_pairing_code
    from ppos_api.main import create_app
    from ppos_api.security import is_loopback, pairing_urls

    if args.log_file:
        _log_to_file(Path(args.log_file))
    settings = _settings(args)
    announce_data_dir(settings)
    host, port = args.host or settings.host, args.port or settings.port
    if args.service and (code := _prepare_service(args)):
        return code
    if not _port_free(host, port):
        # Nothing was started, no browser is opened and the other server's files are left alone.
        print(
            f"error: port {port} is already in use (is Personal OS already running?).\n"
            f"  Open http://127.0.0.1:{port}/ in your browser; `ppos pair` prints a sign-in link\n"
            "  for a browser that is not paired yet. To run a second copy, pass --port <number>.",
            file=sys.stderr,
        )
        return EXIT_NOT_RETRYABLE if args.service else 1
    # the bound address, not the Host header, decides whether the page gets its cookie
    settings.host = host
    settings.port = port
    app = create_app(settings)
    # the browser opens by itself on a normal desktop start (a terminal, a loopback server);
    # --open / --no-open decide
    want = args.open if args.open is not None else (is_loopback(host) and _interactive())
    if args.service:
        want = False  # a background start never opens a window or makes a pairing link
    # A live pairing code is shown only to someone who is looking (a terminal): never written to a
    # service log or a container log, nor made for `--no-open`. `ppos pair` makes one on demand.
    watched = sys.stderr is not None and sys.stderr.isatty()
    links: list[str] = []
    if settings.require_pairing and (want or (not is_loopback(host) and watched)):
        links = pairing_urls(host, port, new_pairing_code(settings))  # one-time, ten minutes
    open_url = links[0] if links else f"http://{host if is_loopback(host) else '127.0.0.1'}:{port}/"
    for warning in settings.trust_warnings():
        print(f"WARNING: {warning}", file=sys.stderr)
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
    log_config["filters"] = {"mask_pair": {"()": "ppos_api.security.MaskPairingCodes"}}
    log_config["handlers"]["access"]["filters"] = ["mask_pair"]
    info = _server_file(settings)
    try:
        info.parent.mkdir(parents=True, exist_ok=True)
        info.write_text(
            json.dumps({"host": host, "port": port, "pid": os.getpid()}), encoding="utf-8"
        )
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


def cmd_migrate(args: argparse.Namespace) -> int:
    settings = _settings(args)
    ensure_data_dir(settings)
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
    settings = _settings(args)
    enforce_data_boundary(settings)
    archive = Path(args.archive)
    if not archive.is_file():
        print(f"error: no such backup file: {archive}", file=sys.stderr)
        return 1
    try:
        passphrase = (
            _passphrase(confirm=False, file=args.passphrase_file) if is_encrypted(archive) else None
        )
        manifest = read_manifest(archive, passphrase, settings)
        print(
            f"restoring backup from {manifest['created_at']} (schema v{manifest['schema_version']})"
        )
        aside = restore_backup(settings, archive, force=args.force, passphrase=passphrase)
    except (tarfile.TarError, gzip.BadGzipFile, EOFError, KeyError, ValueError, OSError) as exc:
        print(f"error: {archive} is not a usable Personal OS backup ({exc})", file=sys.stderr)
        return 1
    if aside:
        print(f"previous data moved to {aside}")
    print(f"restored into {settings.local_data_dir}")
    return 0


def cmd_export(args: argparse.Namespace) -> int:
    path = export_json(_settings(args), Path(args.dest) if args.dest else None)
    print(f"export written: {path}")
    return 0


def cmd_demo(args: argparse.Namespace) -> int:
    from ppos.bootstrap import build_container
    from ppos.demo import seed_demo

    settings = _settings(args)
    if not getattr(args, "data_dir", None) and "PPOS_LOCAL_DATA_DIR" not in os.environ:
        settings = Settings(local_data_dir=Path.home() / "PersonalProductivityDemo")
    counts = seed_demo(build_container(settings))
    print(f"demo workspace ready in {settings.local_data_dir}: {counts}")
    print(f"run it with: ppos --data-dir {settings.local_data_dir} serve")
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
    print(f"LOCAL_DATA_DIR: {settings.local_data_dir}")
    announce_data_dir(settings)
    enforce_data_boundary(settings)
    print("data boundary:  OK (data dir is outside the repository)")
    if settings.db_path.exists():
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
                    "NEXT STEP:      this data is from an older version. "
                    f"Run `{_self_command()} {where}migrate up` (it takes a backup first), "
                    "then start "
                    "the app. `ppos serve` refuses to start until then."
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
    running = _running_server(settings)
    host = args.host or (running[0] if running else settings.host)
    port = args.port or (running[1] if running else settings.port)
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
    from ppos.infrastructure.autostart import AutostartError

    svc = _autostart_service()
    try:
        if svc.supported() and svc.status().enabled:
            if args.yes:
                print("  start at login: " + " ".join(svc.disable()))
            else:
                print("  start at login is on: it would be turned off (`ppos autostart disable`)")
    except AutostartError:
        pass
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
    print("Also remove the app from your browser (Install Personal OS).")
    return 0


def _autostart_service() -> Autostart:
    import subprocess

    from ppos.infrastructure.autostart import RunResult

    def run(cmd: Sequence[str]) -> RunResult:
        try:
            r = subprocess.run(  # noqa: S603
                list(cmd),
                capture_output=True,
                text=True,
                timeout=30,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            return RunResult(127, "", str(exc))
        return RunResult(r.returncode, r.stdout, r.stderr)

    svc = Autostart(
        home=Path.home(),
        env=os.environ,
        runner=run,
        port_free=lambda port: _port_free("127.0.0.1", port),
        have_systemctl=lambda: shutil.which("systemctl") is not None,
    )
    return svc


def cmd_autostart(args: argparse.Namespace) -> int:
    """Start the app at login (opt-in), Linux only."""
    from ppos.infrastructure.autostart import AutostartError, make_plan

    svc = _autostart_service()
    settings = _settings(args)
    plan = make_plan(
        repo_root=REPO_ROOT,
        data_dir=settings.local_data_dir,
        port=args.port or settings.port,
        env=os.environ,
        home=Path.home(),
    )
    try:
        if args.action == "enable":
            lines = svc.enable(plan)
        elif args.action == "disable":
            lines = svc.disable()
        else:
            lines = svc.status(plan).lines()
    except AutostartError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    print("\n".join(lines))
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


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="ppos", description=__doc__)
    parser.add_argument("--version", action="version", version=f"ppos {__version__}")
    parser.add_argument("--data-dir", help="override PPOS_LOCAL_DATA_DIR")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("serve", help="run the API (and built web UI)")
    p.add_argument("--host", help="address to listen on (default 127.0.0.1; 0.0.0.0 exposes it)")
    p.add_argument("--port", type=int, help="port (default 8765)")
    p.add_argument(
        "--open",
        action="store_true",
        default=None,
        help="open the app in your browser (the default when started from a terminal)",
    )
    p.add_argument("--no-open", dest="open", action="store_false", help="do not open a browser")
    p.add_argument("--log-file", help="write what the server prints to this size-limited file")
    p.add_argument(
        "--service",
        action="store_true",
        help="background start (used by `ppos autostart`): no browser, no pairing link, upgrades "
        "the database first (backup written) unless PPOS_NO_AUTO_MIGRATE=1",
    )
    p.set_defaults(func=cmd_serve)

    p = sub.add_parser("autostart", help="start the app at login (opt-in, Linux)")
    p.add_argument("action", choices=["enable", "disable", "status"])
    p.add_argument("--port", type=int, help="enable: port to use (default: the usual one)")
    p.set_defaults(func=cmd_autostart)

    p = sub.add_parser("migrate", help="inspect or apply schema migrations")
    p.add_argument("action", choices=["status", "up", "down"])
    p.add_argument("--target", type=int, help="up: stop at this version")
    p.add_argument("--steps", type=int, default=1, help="down: number of migrations")
    p.add_argument("--yes", action="store_true", help="down: confirm")
    p.add_argument("--no-backup", action="store_true", help="skip the automatic backup")
    p.set_defaults(func=cmd_migrate)

    p = sub.add_parser("backup", help="write a verified backup archive")
    p.add_argument("--label", default="manual", help="short name added to the archive file name")
    p.add_argument("--dest", help="directory (default: LOCAL_DATA_DIR/backups)")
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
    p.add_argument("archive", help="the backup file written by `ppos backup`")
    p.add_argument("--force", action="store_true", help="replace existing data (moved aside)")
    p.add_argument(
        "--passphrase-file",
        help="encrypted backup: read the passphrase from this file (no terminal needed)",
    )
    p.set_defaults(func=cmd_restore)

    p = sub.add_parser("export", help="export all data as JSON")
    p.add_argument("--dest", help="directory (default: LOCAL_DATA_DIR/exports)")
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
    try:
        return int(args.func(args))
    except PposError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
