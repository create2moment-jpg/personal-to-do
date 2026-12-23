"""``ppos doctor --report``: a diagnostics file that is safe to attach to a support request.

It holds versions, the operating system, settings (never secrets or addresses of other
services), the schema level and row counts per table. It never reads note, task or board text,
and in paths the home folder is replaced by ``~`` and the company in a OneDrive folder by ``…``.
"""

from __future__ import annotations

import contextlib
import platform
import re
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

from ppos import __version__
from ppos.infrastructure import migrations as mig
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import connect
from ppos.infrastructure.synced_folders import synced_risks


def _redact(path: Path | str) -> str:
    text = str(path)
    home = str(Path.home())
    text = text.replace(home, "~") if home and home != "/" else text
    return re.sub(r"(OneDrive ?-) ?[^/\\]+", r"\1 …", text)  # the rest is the company's name


def _counts(conn: sqlite3.Connection) -> dict[str, int]:
    names = [
        r[0]
        for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' "
            "ORDER BY name"
        )
    ]
    out: dict[str, int] = {}
    for name in names:
        quoted = '"' + name.replace('"', '""') + '"'
        try:
            out[name] = int(conn.execute(f"SELECT COUNT(*) FROM {quoted}").fetchone()[0])
        except sqlite3.Error:
            out[name] = -1  # a virtual table whose module is not available: not worth failing for
    return out


def build_report(settings: Settings, now: datetime | None = None) -> str:
    """The report as text (see the module docstring for what it leaves out)."""
    from ppos.infrastructure.pairing import Devices

    lines = [
        "Personal OS diagnostics (contains no note, task or board text)",
        f"created: {(now or datetime.now(timezone.utc)).isoformat(timespec='seconds')}",
        "",
        "[versions]",
        f"ppos: {__version__}",
        f"python: {sys.version.split()[0]} ({platform.python_implementation()})",
        f"os: {platform.system()} {platform.release()} ({platform.machine()})",
        "",
        "[settings]",
        f"data folder: {_redact(settings.local_data_dir)}",
        f"backup folder: {_redact(settings.backups_dir)}",
        f"host: {settings.host}  port: {settings.port}",
        f"auth: {settings.auth}  require_pairing: {settings.require_pairing}",
        f"api token source: {'environment' if settings.api_token else 'file in the data folder'}",
        f"allowed extra hosts: {len(settings.allowed_hosts)}",
        f"paired browsers: {Devices(settings).count()}"
        f" ({sum(1 for r in Devices(settings).entries() if r['bound'] != 'yes')} not confirmed)",
        *(f"WARNING: {w}" for w in settings.trust_warnings()),
        *(f"WARNING: {r.title} ({r.service})" for r in synced_risks(settings)),
        f"local AI provider: {settings.llm_provider}  (address set: {bool(settings.llm_base_url)})",
        f"remote AI allowed: {settings.llm_allow_remote}  ocr: {settings.ocr_enabled}",
        f"web app built: {(settings.web_dist_dir / 'index.html').exists()}",
        "",
        "[database]",
    ]
    if not settings.db_path.exists():
        lines.append("not created yet")
    else:
        conn = connect(settings.db_path)
        try:
            todo = mig.pending(conn, mig.discover(settings.migrations_dir))
            lines.append(f"schema version: {mig.current_version(conn)}  pending: {len(todo)}")
            lines.append(f"integrity: {conn.execute('PRAGMA integrity_check').fetchone()[0]}")
            lines.append(f"size: {settings.db_path.stat().st_size // 1024} KB")
            lines.append("rows per table:")
            lines += [f"  {n}: {c}" for n, c in _counts(conn).items()]
        finally:
            conn.close()
    backups = (
        sorted(settings.backups_dir.glob("*.tar.gz*")) if settings.backups_dir.is_dir() else []
    )
    lines += ["", "[backups]", f"files: {len(backups)}"]
    if backups:
        newest = max(backups, key=lambda p: p.stat().st_mtime)
        stamp = datetime.fromtimestamp(newest.stat().st_mtime, timezone.utc).isoformat(
            timespec="minutes"
        )
        lines.append(f"newest: {stamp}")
    return "\n".join(lines) + "\n"


def write_report(settings: Settings, dest: Path | None = None) -> Path:
    """Write the report to ``dest`` (a folder or file; default: the data folder's exports)."""
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    target = dest or settings.local_data_dir / "exports"
    if target.suffix == "":
        target.mkdir(parents=True, exist_ok=True)
        target = target / f"ppos-diagnostics-{stamp}.txt"
    target.write_text(build_report(settings), encoding="utf-8")
    with contextlib.suppress(
        OSError
    ):  # a support file: owner only, like the rest of the data folder
        target.chmod(0o600)
    return target
