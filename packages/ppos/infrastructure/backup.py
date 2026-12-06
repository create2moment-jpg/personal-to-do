"""Backup, restore and export for LOCAL_DATA_DIR.

A backup is a ``.tar.gz`` containing a consistent SQLite snapshot (via the
online backup API, safe while the app runs), every other private file except
caches/backups/exports, and a ``manifest.json`` with SHA-256 checksums that
restore verifies before touching anything.
"""

from __future__ import annotations

import hashlib
import io
import json
import re
import shutil
import sqlite3
import tarfile
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path, PurePosixPath
from typing import Any

from ppos import __version__
from ppos.infrastructure.backup_crypto import (
    BackupCryptoError,
    decrypt_file,
    encrypt_file,
    is_encrypted,
)
from ppos.infrastructure.config import Settings, ensure_data_dir
from ppos.infrastructure.db import connect
from ppos.infrastructure.migrations import current_version
from ppos.shared.errors import PposError

EXCLUDED_TOP_LEVEL = {"backups", "cache", "exports"}
MANIFEST = "manifest.json"
DB_REL = "db/ppos.sqlite3"


class BackupError(PposError):
    pass


@dataclass(frozen=True)
class BackupInfo:
    path: Path
    files: int
    schema_version: int
    created_at: str


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def create_backup(
    settings: Settings,
    label: str = "manual",
    dest_dir: Path | None = None,
    passphrase: str | None = None,
) -> BackupInfo:
    """Write a verified archive; with a passphrase it is encrypted (AES-256-GCM, scrypt)."""
    if passphrase is None:
        return _create_backup(settings, label, dest_dir)
    plain = _create_backup(settings, label, dest_dir)
    encrypted = plain.path.with_name(plain.path.name + ".enc")
    try:
        encrypt_file(plain.path, encrypted, passphrase)
    finally:
        plain.path.unlink(missing_ok=True)  # never leave the unencrypted archive behind
    return BackupInfo(encrypted, plain.files, plain.schema_version, plain.created_at)


def _create_backup(
    settings: Settings, label: str = "manual", dest_dir: Path | None = None
) -> BackupInfo:
    root = ensure_data_dir(settings)
    dest_dir = dest_dir or settings.backups_dir
    dest_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    safe_label = "".join(c for c in label if c.isalnum() or c in "-_")[:40] or "backup"
    out = dest_dir / f"ppos-{stamp}-{safe_label}.tar.gz"

    with tempfile.TemporaryDirectory(prefix="ppos-backup-") as tmp:
        staging = Path(tmp)
        files: dict[str, str] = {}
        schema_version = 0
        if settings.db_path.exists():
            snap = staging / "ppos.sqlite3"
            src = connect(settings.db_path)
            dst = sqlite3.connect(snap)
            try:
                src.backup(dst)
                schema_version = current_version(dst)
            finally:
                dst.close()
                src.close()
            files[DB_REL] = _sha256(snap)

        others: list[tuple[str, Path]] = []
        for path in sorted(root.rglob("*")):
            rel = path.relative_to(root)
            if not path.is_file() or path.is_symlink():
                continue
            if rel.parts[0] in EXCLUDED_TOP_LEVEL or rel.parts[0] == "db":
                continue
            others.append((rel.as_posix(), path))
            files[rel.as_posix()] = _sha256(path)

        manifest: dict[str, Any] = {
            "format": 1,
            "app_version": __version__,
            "schema_version": schema_version,
            "created_at": datetime.now(timezone.utc).isoformat(),
            "label": label,
            "files": files,
        }
        with tarfile.open(out, "w:gz") as tar:
            data = json.dumps(manifest, indent=2).encode()
            info = tarfile.TarInfo(MANIFEST)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
            if DB_REL in files:
                tar.add(staging / "ppos.sqlite3", arcname=DB_REL)
            for rel_name, path in others:
                tar.add(path, arcname=rel_name)
    out.chmod(0o600)
    return BackupInfo(out, len(files), schema_version, manifest["created_at"])


# ---------------------------------------------------------------- app backups (Settings)
AUTO_LABEL = "auto"
AUTO_FILE = "auto-backup.json"
AUTO_EVERY_HOURS = 24
AUTO_KEEP_DEFAULT = 7
MAX_KEEP = 365
_BACKUP_NAME = re.compile(r"^ppos-\d{8}T\d{6}\d*Z-[A-Za-z0-9_-]+\.tar\.gz(\.enc)?$")


@dataclass(frozen=True)
class BackupFile:
    name: str
    created_at: datetime
    size: int
    encrypted: bool
    automatic: bool


def list_backups(settings: Settings) -> list[BackupFile]:
    """Backups in the data folder's backups directory, newest first."""
    out = []
    if settings.backups_dir.is_dir():
        for p in settings.backups_dir.iterdir():
            if p.is_file() and not p.is_symlink() and _BACKUP_NAME.match(p.name):
                st = p.stat()
                out.append(
                    BackupFile(
                        p.name,
                        datetime.fromtimestamp(st.st_mtime, tz=timezone.utc),
                        st.st_size,
                        p.name.endswith(".enc"),
                        f"-{AUTO_LABEL}.tar.gz" in p.name,
                    )
                )
    return sorted(out, key=lambda b: b.created_at, reverse=True)


def backup_path(settings: Settings, name: str) -> Path:
    """The file for a listed backup name; anything else (paths, other files) is refused."""
    if not _BACKUP_NAME.match(name):
        raise BackupError("not a backup file")
    path = settings.backups_dir / name
    if not path.is_file() or path.is_symlink():
        raise BackupError("that backup no longer exists")
    return path


def auto_settings(settings: Settings) -> dict[str, Any]:
    path = settings.backups_dir / AUTO_FILE
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return {
            "enabled": bool(data.get("enabled", True)),
            "keep": max(1, min(int(data.get("keep", AUTO_KEEP_DEFAULT)), MAX_KEEP)),
        }
    except (OSError, ValueError, TypeError):
        return {"enabled": True, "keep": AUTO_KEEP_DEFAULT}  # on by default (daily)


def set_auto_settings(settings: Settings, enabled: bool, keep: int) -> dict[str, Any]:
    if not 1 <= keep <= MAX_KEEP:
        raise BackupError(f"keep between 1 and {MAX_KEEP} automatic backups")
    settings.backups_dir.mkdir(parents=True, exist_ok=True)
    (settings.backups_dir / AUTO_FILE).write_text(
        json.dumps({"enabled": enabled, "keep": keep}), encoding="utf-8"
    )
    return auto_settings(settings)


def auto_backups_beyond(settings: Settings, keep: int) -> int:
    """How many automatic backups keeping only ``keep`` would delete."""
    return max(0, sum(1 for b in list_backups(settings) if b.automatic) - keep)


def prune_auto_backups(settings: Settings, keep: int) -> int:
    """Delete the oldest automatic backups beyond ``keep``; manual ones are never touched."""
    old = [b for b in list_backups(settings) if b.automatic][keep:]
    for b in old:
        (settings.backups_dir / b.name).unlink(missing_ok=True)
    return len(old)


def auto_backup_if_due(settings: Settings, now: datetime | None = None) -> BackupInfo | None:
    """Daily automatic backup (unencrypted — it has no passphrase to use), then prune."""
    cfg = auto_settings(settings)
    if not cfg["enabled"] or not settings.db_path.exists():
        return None
    now = now or datetime.now(timezone.utc)
    last = next((b for b in list_backups(settings) if b.automatic), None)
    if last and now - last.created_at < timedelta(hours=AUTO_EVERY_HOURS):
        return None
    info = create_backup(settings, label=AUTO_LABEL)
    prune_auto_backups(settings, cfg["keep"])
    return info


def _safe_members(tar: tarfile.TarFile) -> list[tarfile.TarInfo]:
    members = []
    for m in tar.getmembers():
        p = PurePosixPath(m.name)
        if p.is_absolute() or ".." in p.parts or not (m.isfile() or m.isdir()):
            raise BackupError(f"unsafe archive member: {m.name}")
        members.append(m)
    return members


@contextmanager
def _plain_archive(archive: Path, passphrase: str | None) -> Iterator[Path]:
    """The archive itself, or a temporary decrypted copy (0600, deleted afterwards)."""
    if not is_encrypted(archive):
        yield archive
        return
    if not passphrase:
        raise BackupCryptoError("this backup is encrypted — a passphrase is needed")
    with tempfile.TemporaryDirectory(prefix="ppos-decrypt-") as tmp:
        plain = Path(tmp) / "backup.tar.gz"
        decrypt_file(archive, plain, passphrase)
        yield plain


def read_manifest(archive: Path, passphrase: str | None = None) -> dict[str, Any]:
    with _plain_archive(archive, passphrase) as plain:
        return _read_manifest(plain)


def _read_manifest(archive: Path) -> dict[str, Any]:
    with tarfile.open(archive, "r:gz") as tar:
        fh = tar.extractfile(MANIFEST)
        if fh is None:
            raise BackupError("backup has no manifest")
        manifest: dict[str, Any] = json.loads(fh.read())
        return manifest


def restore_backup(
    settings: Settings, archive: Path, *, force: bool = False, passphrase: str | None = None
) -> Path | None:
    with _plain_archive(archive, passphrase) as plain:
        return _restore_backup(settings, plain, force=force)


def _restore_backup(settings: Settings, archive: Path, *, force: bool = False) -> Path | None:
    """Restore ``archive`` into LOCAL_DATA_DIR.

    Verifies every checksum in a staging directory first. If the data dir
    already holds a database, ``force`` is required and the current contents
    are moved aside (never deleted) to ``<data_dir>.pre-restore-<stamp>``,
    whose path is returned.
    """
    root = settings.local_data_dir
    with tempfile.TemporaryDirectory(prefix="ppos-restore-") as tmp:
        staging = Path(tmp) / "data"
        staging.mkdir()
        with tarfile.open(archive, "r:gz") as tar:
            members = _safe_members(tar)
            if hasattr(tarfile, "data_filter"):  # defence in depth on patched Pythons
                tar.extractall(staging, members=members, filter="data")
            else:
                tar.extractall(staging, members=members)  # noqa: S202 - members validated above
        manifest = json.loads((staging / MANIFEST).read_text(encoding="utf-8"))
        if manifest.get("format") != 1:
            raise BackupError(f"unsupported backup format {manifest.get('format')}")
        for rel, expected in manifest["files"].items():
            target = staging / rel
            if not target.is_file() or _sha256(target) != expected:
                raise BackupError(f"checksum mismatch for {rel}; backup is corrupt")
        (staging / MANIFEST).unlink()

        moved_aside: Path | None = None
        if settings.db_path.exists():
            if not force:
                raise BackupError(
                    f"{root} already contains a database; re-run with --force to replace it "
                    "(current data will be moved aside, not deleted)"
                )
            stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
            moved_aside = root.with_name(f"{root.name}.pre-restore-{stamp}")
            shutil.move(str(root), moved_aside)
            # Keep historical backups with the live data dir.
            if (moved_aside / "backups").exists():
                (root).mkdir(parents=True)
                shutil.move(str(moved_aside / "backups"), root / "backups")
        root.mkdir(parents=True, exist_ok=True)
        for item in staging.iterdir():
            dest = root / item.name
            if dest.exists():
                if dest.is_dir():
                    shutil.copytree(item, dest, dirs_exist_ok=True)
                else:
                    shutil.copy2(item, dest)
            else:
                shutil.move(str(item), dest)
    for stale in ("ppos.sqlite3-wal", "ppos.sqlite3-shm"):
        (root / "db" / stale).unlink(missing_ok=True)
    ensure_data_dir(settings)
    return moved_aside


def restore_into_running_app(
    settings: Settings, archive: Path, passphrase: str | None = None
) -> dict[str, Any]:
    """Replace this workspace with ``archive`` while the app runs (the in-app Restore).

    Same code as ``ppos restore --force``: the archive is verified in a staging folder
    first; the current data is moved aside (never deleted) and a fresh backup of it is
    written to the backups folder before anything changes. Returns what happened.
    """
    from ppos.infrastructure.migrations import discover, upgrade

    try:
        manifest = read_manifest(archive, passphrase)
    except (tarfile.TarError, EOFError, OSError, KeyError, ValueError) as exc:
        raise BackupError("that file is not a Personal OS backup") from exc
    known = max((m.version for m in discover(settings.migrations_dir)), default=0)
    if int(manifest.get("schema_version", 0)) > known:
        raise BackupError(
            "that backup was made by a newer version of the app; update the app first"
        )
    safety = create_backup(settings, label="before-restore")  # the way back
    try:
        aside = restore_backup(settings, archive, force=True, passphrase=passphrase)
    except (tarfile.TarError, EOFError, OSError, KeyError, ValueError) as exc:
        raise BackupError("that file is not a usable Personal OS backup") from exc
    conn = connect(settings.db_path)
    try:
        upgrade(conn, discover(settings.migrations_dir))
    finally:
        conn.close()
    # The moved-aside folder is a full plaintext copy of the old data. Once the safety backup
    # is proven readable it holds the same thing, so the copy goes; if that cannot be shown it
    # is kept and reported (Settings lists it with a Delete button, `ppos uninstall` names it).
    kept = aside
    if aside is not None and _safety_is_good(safety.path):
        shutil.rmtree(aside, ignore_errors=True)
        kept = aside if aside.exists() else None
    return {
        "restored_from": manifest.get("created_at"),
        "safety_backup": safety.path.name,
        "previous_data": str(kept) if kept else None,
    }


def _safety_is_good(archive: Path) -> bool:
    """Every file in the (unencrypted) safety backup matches its checksum."""
    try:
        with tarfile.open(archive, "r:gz") as tar, tempfile.TemporaryDirectory() as tmp:
            members = _safe_members(tar)
            if hasattr(tarfile, "data_filter"):
                tar.extractall(tmp, members=members, filter="data")
            else:
                tar.extractall(tmp, members=members)  # noqa: S202 - members validated above
            manifest = json.loads((Path(tmp) / MANIFEST).read_text(encoding="utf-8"))
            return all(
                (Path(tmp) / rel).is_file() and _sha256(Path(tmp) / rel) == want
                for rel, want in manifest["files"].items()
            )
    except (tarfile.TarError, EOFError, OSError, KeyError, ValueError):
        return False


def previous_copies(settings: Settings) -> list[tuple[Path, int]]:
    """Folders ``<data_dir>.pre-restore-*`` left beside the data folder, with their size."""
    root = settings.local_data_dir
    out = []
    for p in sorted(root.parent.glob(f"{root.name}.pre-restore-*")):
        if p.is_dir():
            size = sum(f.stat().st_size for f in p.rglob("*") if f.is_file())
            out.append((p, size))
    return out


def delete_previous_copy(settings: Settings, name: str) -> None:
    for p, _ in previous_copies(settings):
        if p.name == name:
            shutil.rmtree(p)
            return
    raise BackupError("no such previous-data folder")


# Derived data, rebuilt from the rest: never exported (and binary vectors aren't JSON).
EXPORT_EXCLUDED_PREFIXES = ("sqlite_", "search_index")
EXPORT_EXCLUDED = {"embeddings": "search-by-meaning vectors; rebuilt by Assistant → update index"}


def export_tables(conn: sqlite3.Connection) -> list[str]:
    """Every table holding your data — discovered from the schema, so new features are included."""
    names = [
        r[0]
        for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    ]
    return [
        n for n in names
        if not n.startswith(EXPORT_EXCLUDED_PREFIXES) and n not in EXPORT_EXCLUDED
    ]  # fmt: skip


def export_json(settings: Settings, dest: Path | None = None) -> Path:
    """Portable, human-readable export of all your data (format 2).

    Original document files are not inlined: they stay in the data folder
    (``documents[].storage_path``) and are included in backups.
    """
    root = ensure_data_dir(settings)
    dest = dest or root / "exports" / (
        f"ppos-export-{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}.json"
    )
    conn = connect(settings.db_path)
    try:
        payload: dict[str, Any] = {
            "format": 2,
            "app_version": __version__,
            "exported_at": datetime.now(timezone.utc).isoformat(),
            "schema_version": current_version(conn),
            "excluded": EXPORT_EXCLUDED
            | {"search_index": "full-text index; rebuilt automatically"},
            "tables": {},
        }
        for table in export_tables(conn):
            rows = conn.execute(f'SELECT * FROM "{table}"').fetchall()  # names from sqlite_master
            payload["tables"][table] = [dict(r) for r in rows]
    finally:
        conn.close()
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    dest.chmod(0o600)
    return dest
