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
import os
import re
import shutil
import sqlite3
import tarfile
import tempfile
from collections.abc import Callable, Iterator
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
from ppos.infrastructure.db import close_all_connections, connect
from ppos.infrastructure.migrations import current_version
from ppos.shared.errors import PposError

EXCLUDED_TOP_LEVEL = {"backups", "cache", "exports"}
# Credentials of THIS install. A backup never carries them, and a restore keeps the live ones:
# otherwise restoring (or losing) a backup would bring revoked browsers back and put the API
# token on a disk copy.
LIVE_SECRETS = (
    "config/api_token",
    "config/devices.json",
    "config/pairing_codes.json",
    "config/server.json",
)
MANIFEST = "manifest.json"
DB_REL = "db/ppos.sqlite3"
PARTIAL = ".partial"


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


def stage_dir(settings: Settings, kind: str) -> Path:
    """A private (0700) scratch folder beside the data folder, on the same filesystem.

    Plaintext copies of your data never go to the system temp folder (often tmpfs, shared and
    not cleaned after a crash); ``recover_interrupted_restore`` removes what a crash left.
    """
    parent = settings.local_data_dir.parent
    parent.mkdir(parents=True, exist_ok=True)
    return Path(tempfile.mkdtemp(prefix=f"{_tmp_prefix(settings)}{kind}-", dir=parent))


def _tmp_prefix(settings: Settings) -> str:
    return f".{settings.local_data_dir.name}.tmp-"


@contextmanager
def staging(settings: Settings, kind: str) -> Iterator[Path]:
    path = stage_dir(settings, kind)
    try:
        yield path
    finally:
        shutil.rmtree(path, ignore_errors=True)


def create_backup(
    settings: Settings,
    label: str = "manual",
    dest_dir: Path | None = None,
    passphrase: str | None = None,
) -> BackupInfo:
    """Write a verified archive; with a passphrase it is encrypted (AES-256-GCM, scrypt).

    The archive is written to a ``.partial`` file (0600) and renamed only when complete, so a
    crash never leaves something that looks like a backup but is cut short.
    """
    if passphrase is None:
        return _create_backup(settings, label, dest_dir)
    plain = _create_backup(settings, label, dest_dir, keep_partial=True)
    final = plain.path.with_name(plain.path.name[: -len(PARTIAL)] + ".enc")
    partial = final.with_name(final.name + PARTIAL)
    try:
        encrypt_file(plain.path, partial, passphrase)
        _sync(partial)
        partial.replace(final)
    finally:
        plain.path.unlink(missing_ok=True)  # never leave the unencrypted archive behind
        partial.unlink(missing_ok=True)
    return BackupInfo(final, plain.files, plain.schema_version, plain.created_at)


def _sync(path: Path) -> None:
    # Windows' fsync (_commit) needs a handle opened for writing; read-only gives EBADF.
    flags = os.O_RDONLY if os.name == "posix" else os.O_RDWR | getattr(os, "O_BINARY", 0)
    fd = os.open(path, flags)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _create_backup(
    settings: Settings,
    label: str = "manual",
    dest_dir: Path | None = None,
    keep_partial: bool = False,
) -> BackupInfo:
    """``keep_partial``: leave the finished plaintext archive under its ``.partial`` name, for
    the caller to encrypt (the returned path is that file)."""
    root = ensure_data_dir(settings)
    dest_dir = dest_dir or settings.backups_dir
    dest_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    safe_label = "".join(c for c in label if c.isalnum() or c in "-_")[:40] or "backup"
    out = dest_dir / f"ppos-{stamp}-{safe_label}.tar.gz"
    partial = out.with_name(out.name + PARTIAL)

    with staging(settings, "backup") as tmp:
        files: dict[str, str] = {}
        schema_version = 0
        if settings.db_path.exists():
            snap = tmp / "ppos.sqlite3"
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
            if rel.as_posix() in LIVE_SECRETS:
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
        try:
            fd = os.open(
                partial, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_BINARY", 0), 0o600
            )
            with os.fdopen(fd, "wb") as raw, tarfile.open(fileobj=raw, mode="w:gz") as tar:
                data = json.dumps(manifest, indent=2).encode()
                info = tarfile.TarInfo(MANIFEST)
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
                if DB_REL in files:
                    tar.add(tmp / "ppos.sqlite3", arcname=DB_REL)
                for rel_name, path in others:
                    tar.add(path, arcname=rel_name)
            _sync(partial)
            if keep_partial:
                return BackupInfo(partial, len(files), schema_version, manifest["created_at"])
            partial.replace(out)
        except BaseException:
            partial.unlink(missing_ok=True)
            raise
    return BackupInfo(out, len(files), schema_version, manifest["created_at"])


def clean_partial_backups(settings: Settings, older_than_seconds: float = 60.0) -> int:
    """Remove ``.partial`` files a crash left in the backups folder (never listed as backups)."""
    removed = 0
    if settings.backups_dir.is_dir():
        now = datetime.now(timezone.utc).timestamp()
        for p in settings.backups_dir.glob(f"ppos-*{PARTIAL}"):
            try:
                if p.is_file() and now - p.stat().st_mtime >= older_than_seconds:
                    p.unlink()
                    removed += 1
            except OSError:
                pass
    return removed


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
def _plain_archive(
    archive: Path, passphrase: str | None, settings: Settings | None = None
) -> Iterator[Path]:
    """The archive itself, or a temporary decrypted copy (0600, in a private folder, deleted)."""
    if not is_encrypted(archive):
        yield archive
        return
    if not passphrase:
        raise BackupCryptoError("this backup is encrypted — a passphrase is needed")
    if settings is not None:
        with staging(settings, "decrypt") as tmp:
            plain = tmp / "backup.tar.gz"
            decrypt_file(archive, plain, passphrase)
            yield plain
        return
    with tempfile.TemporaryDirectory(prefix="ppos-decrypt-") as tmp_name:
        plain = Path(tmp_name) / "backup.tar.gz"
        decrypt_file(archive, plain, passphrase)
        yield plain


def read_manifest(
    archive: Path, passphrase: str | None = None, settings: Settings | None = None
) -> dict[str, Any]:
    with _plain_archive(archive, passphrase, settings) as plain:
        return _read_manifest(plain)


def _read_manifest(archive: Path) -> dict[str, Any]:
    with tarfile.open(archive, "r:gz") as tar:
        fh = tar.extractfile(MANIFEST)
        if fh is None:
            raise BackupError("backup has no manifest")
        manifest: dict[str, Any] = json.loads(fh.read())
        return manifest


def restore_backup(
    settings: Settings,
    archive: Path,
    *,
    force: bool = False,
    passphrase: str | None = None,
    before_swap: Callable[[], None] | None = None,
) -> Path | None:
    """``before_swap`` runs once the archive is verified and nothing has changed yet (the
    in-app restore takes its safety backup there, so a corrupt file costs nothing)."""
    with _plain_archive(archive, passphrase, settings) as plain:
        return _restore_backup(settings, plain, force=force, before_swap=before_swap)


# ---------------------------------------------------------------- crash-safe swap
# Replacing the data folder is two renames: the live folder moves aside, the verified new one
# takes its place. Both folders are siblings on the same filesystem (a rename, never a copy), and
# a journal beside the data folder says where each one is, so a crash at ANY point is resolved
# on the next start: if the new folder is not yet live the old data is put back, otherwise the
# restore is completed. Nothing is ever deleted by that recovery.
NOTICE_FILE = "restore-notice.json"


def journal_path(settings: Settings) -> Path:
    root = settings.local_data_dir
    return root.parent / f".{root.name}.restore-journal.json"


def _sync_dir(path: Path) -> None:
    if os.name != "posix":
        return
    try:
        fd = os.open(path, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    except OSError:
        pass


def _write_journal(settings: Settings, data: dict[str, Any]) -> None:
    path = journal_path(settings)
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_BINARY", 0), 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(data, fh)
        fh.flush()
        os.fsync(fh.fileno())
    tmp.replace(path)
    _sync_dir(path.parent)


def _checkpoint(step: str) -> None:
    """A boundary between two steps of the swap. Tests raise here to simulate a crash."""


def _carry_backups(aside: Path, root: Path) -> None:
    """Backups made so far stay with the live data folder."""
    old = aside / "backups"
    if not old.is_dir():
        return
    new = root / "backups"
    if not new.exists():
        old.rename(new)
        return
    for item in old.iterdir():
        if not (new / item.name).exists():
            item.rename(new / item.name)


def _finish_swap(settings: Settings, aside: Path) -> None:
    root = settings.local_data_dir
    _carry_backups(aside, root)
    for stale in ("ppos.sqlite3-wal", "ppos.sqlite3-shm"):
        (root / "db" / stale).unlink(missing_ok=True)
    ensure_data_dir(settings)


def _swap_in(settings: Settings, new_dir: Path, aside: Path, *, staged: bool) -> None:
    """Make ``new_dir`` the data folder; the current one goes to ``aside``. Crash-safe."""
    root = settings.local_data_dir
    journal = {
        "version": 1,
        "phase": "staged",
        "root": str(root),
        "new": str(new_dir),
        "new_is_staging": staged,
        "aside": str(aside),
        "started": datetime.now(timezone.utc).isoformat(),
    }
    try:
        _write_journal(settings, journal)
        _checkpoint("staged")
        close_all_connections(settings.db_path)  # Windows cannot rename a folder with open files
        root.rename(aside)
        _write_journal(settings, {**journal, "phase": "aside"})
        _checkpoint("aside")
        new_dir.rename(root)
        _sync_dir(root.parent)
        _write_journal(settings, {**journal, "phase": "live"})
        _checkpoint("live")
        _finish_swap(settings, aside)
        _checkpoint("finished")
        journal_path(settings).unlink(missing_ok=True)
    except Exception as exc:
        recover_interrupted_restore(settings, notify=False)  # put things back before reporting
        if isinstance(exc, OSError):
            raise BackupError(
                f"the data folder could not be swapped ({exc}); your data was left as it was"
            ) from exc
        raise


def _stamp() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def recover_interrupted_restore(
    settings: Settings, *, notify: bool = True
) -> dict[str, Any] | None:
    """Finish or undo a restore that a crash cut short; remove scratch folders it left.

    Returns ``{"outcome": "unchanged" | "rolled_back" | "completed", ...}`` or None when there
    was nothing to do. With ``notify`` the result is kept for Settings and the banner.
    """
    root = settings.local_data_dir
    jp = journal_path(settings)
    result: dict[str, Any] | None = None
    if jp.exists():
        try:
            j = json.loads(jp.read_text(encoding="utf-8"))
            new, aside = Path(j["new"]), Path(j["aside"])
            staged = bool(j.get("new_is_staging", True))
        except (OSError, ValueError, KeyError, TypeError):
            jp.rename(jp.with_name(jp.name + ".unreadable"))
            j = None
        if j is not None:
            kept: Path | None = None
            if not aside.exists():  # nothing had moved yet: the data is as it was
                outcome = "unchanged"
                if staged:
                    shutil.rmtree(new, ignore_errors=True)
            elif new.exists() or not root.exists():  # the new folder never went live: put back
                outcome = "rolled_back"
                if root.exists():  # something created an empty workspace meanwhile: keep it aside
                    kept = root.with_name(f"{root.name}.pre-restore-stray-{_stamp()}")
                    root.rename(kept)
                aside.rename(root)
                if staged:
                    shutil.rmtree(new, ignore_errors=True)
            else:  # both renames happened: finish the job
                outcome = "completed"
                _finish_swap(settings, aside)
                kept = aside if aside.exists() else None
            jp.unlink(missing_ok=True)
            result = {"outcome": outcome, "kept": str(kept) if kept else None}
    prefix = _tmp_prefix(settings)
    for leftover in root.parent.glob(f"{prefix}*") if root.parent.is_dir() else []:
        if leftover.is_dir():
            shutil.rmtree(leftover, ignore_errors=True)
    clean_partial_backups(settings, older_than_seconds=0)
    if result and notify:
        _write_notice(settings, result)
    return result


_NOTICE_TEXT = {
    "unchanged": "A restore was interrupted before it changed anything — your data is as it was.",
    "rolled_back": "A restore was interrupted — your previous data was put back.",
    "completed": "A restore was interrupted — it was completed; your restored data is in place.",
}  # fmt: skip


def _write_notice(settings: Settings, result: dict[str, Any]) -> None:
    try:
        path = ensure_data_dir(settings) / "cache" / NOTICE_FILE
        path.write_text(
            json.dumps(
                {
                    "outcome": result["outcome"],
                    "message": _NOTICE_TEXT[result["outcome"]],
                    "kept": result.get("kept"),
                    "at": datetime.now(timezone.utc).isoformat(),
                }
            ),
            encoding="utf-8",
        )
    except OSError:
        pass


def restore_notice(settings: Settings) -> dict[str, Any] | None:
    try:
        data = json.loads(
            (settings.local_data_dir / "cache" / NOTICE_FILE).read_text(encoding="utf-8")
        )
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def dismiss_restore_notice(settings: Settings) -> None:
    (settings.local_data_dir / "cache" / NOTICE_FILE).unlink(missing_ok=True)


def _restore_backup(
    settings: Settings,
    archive: Path,
    *,
    force: bool = False,
    before_swap: Callable[[], None] | None = None,
) -> Path | None:
    """Restore ``archive`` into LOCAL_DATA_DIR.

    Verifies every checksum in a staging folder (beside the data folder, same filesystem) first.
    If the data dir already holds a database, ``force`` is required and the current contents
    are moved aside (never deleted) to ``<data_dir>.pre-restore-<stamp>``, whose path is
    returned. The swap itself is journalled and crash-safe (see ``recover_interrupted_restore``).
    """
    root = settings.local_data_dir
    stage = stage_dir(settings, "restore-new")
    try:
        with tarfile.open(archive, "r:gz") as tar:
            members = _safe_members(tar)
            if hasattr(tarfile, "data_filter"):  # defence in depth on patched Pythons
                tar.extractall(stage, members=members, filter="data")
            else:
                tar.extractall(stage, members=members)  # noqa: S202 - members validated above
        manifest = json.loads((stage / MANIFEST).read_text(encoding="utf-8"))
        if manifest.get("format") != 1:
            raise BackupError(f"unsupported backup format {manifest.get('format')}")
        for rel, expected in manifest["files"].items():
            target = stage / rel
            if not target.is_file() or _sha256(target) != expected:
                raise BackupError(f"checksum mismatch for {rel}; backup is corrupt")
        (stage / MANIFEST).unlink()
        _keep_live_secrets(root, stage)
        if settings.db_path.exists() and not force:
            raise BackupError(
                f"{root} already contains a database; re-run with --force to replace it "
                "(current data will be moved aside, not deleted)"
            )
        if before_swap is not None:
            before_swap()
    except Exception:
        shutil.rmtree(stage, ignore_errors=True)
        raise

    if not settings.db_path.exists():  # nothing to lose: fill the (new or empty) folder
        root.mkdir(parents=True, exist_ok=True)
        for item in stage.iterdir():
            dest = root / item.name
            if dest.exists():
                if dest.is_dir():
                    shutil.copytree(item, dest, dirs_exist_ok=True)
                else:
                    shutil.copy2(item, dest)
            else:
                item.rename(dest)
        shutil.rmtree(stage, ignore_errors=True)
        for stale in ("ppos.sqlite3-wal", "ppos.sqlite3-shm"):
            (root / "db" / stale).unlink(missing_ok=True)
        ensure_data_dir(settings)
        return None

    aside = _free_name(root.with_name(f"{root.name}.pre-restore-{_stamp()}"))
    _swap_in(settings, stage, aside, staged=True)
    return aside


def _keep_live_secrets(root: Path, stage: Path) -> None:
    """The restored folder keeps THIS install's token and paired browsers, never those of the backup
    (older backups carried them): a revoked browser stays revoked, and the token does not change."""
    for rel in LIVE_SECRETS:
        (stage / rel).unlink(missing_ok=True)
        live = root / rel
        if live.is_file() and not live.is_symlink():
            (stage / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(live, stage / rel)


def _free_name(path: Path) -> Path:
    candidate, n = path, 1
    while candidate.exists():
        candidate = path.with_name(f"{path.name}-{n}")
        n += 1
    return candidate


def restore_into_running_app(
    settings: Settings, archive: Path, passphrase: str | None = None
) -> dict[str, Any]:
    """Replace this workspace with ``archive`` while the app runs (the in-app Restore).

    Same code as ``ppos restore --force``: the archive is verified in a staging folder
    first; the current data is moved aside (never deleted) and a fresh backup of it is
    written to the backups folder before anything changes. Returns what happened.
    """
    from ppos.infrastructure.migrations import discover

    try:
        manifest = read_manifest(archive, passphrase, settings)
    except (tarfile.TarError, EOFError, OSError, KeyError, ValueError) as exc:
        raise BackupError("that file is not a Personal OS backup") from exc
    known = max((m.version for m in discover(settings.migrations_dir)), default=0)
    if int(manifest.get("schema_version", 0)) > known:
        raise BackupError(
            "that backup was made by a newer version of the app; update the app first"
        )
    safety: list[BackupInfo] = []

    def take_safety_backup() -> None:  # after the archive proved sound, before anything changes
        safety.append(create_backup(settings, label="before-restore"))  # the way back

    try:
        aside = restore_backup(
            settings, archive, force=True, passphrase=passphrase, before_swap=take_safety_backup
        )
    except (tarfile.TarError, EOFError, OSError, KeyError, ValueError) as exc:
        raise BackupError("that file is not a usable Personal OS backup") from exc
    return _after_swap(settings, manifest.get("created_at"), safety[0].path, aside)


def _after_swap(
    settings: Settings, restored_from: Any, safety: Path, aside: Path | None
) -> dict[str, Any]:
    from ppos.infrastructure.migrations import discover, upgrade

    conn = connect(settings.db_path)
    try:
        upgrade(conn, discover(settings.migrations_dir))
    finally:
        conn.close()
    # The moved-aside folder is a full plaintext copy of the old data. Once the safety backup
    # is proven readable it holds the same thing, so the copy goes; if that cannot be shown it
    # is kept and reported (Settings lists it with Put back / Delete, `ppos uninstall` names it).
    kept = aside
    if aside is not None and _safety_is_good(safety, settings):
        shutil.rmtree(aside, ignore_errors=True)
        kept = aside if aside.exists() else None
    return {
        "restored_from": restored_from,
        "safety_backup": safety.name,
        "previous_data": str(kept) if kept else None,
    }


def _safety_is_good(archive: Path, settings: Settings | None = None) -> bool:
    """Every file in the (unencrypted) safety backup matches its checksum."""
    try:
        with tarfile.open(archive, "r:gz") as tar, _scratch(settings) as tmp_name:
            tmp = Path(tmp_name)
            members = _safe_members(tar)
            if hasattr(tarfile, "data_filter"):
                tar.extractall(tmp, members=members, filter="data")
            else:
                tar.extractall(tmp, members=members)  # noqa: S202 - members validated above
            manifest = json.loads((tmp / MANIFEST).read_text(encoding="utf-8"))
            return all(
                (tmp / rel).is_file() and _sha256(tmp / rel) == want
                for rel, want in manifest["files"].items()
            )
    except (tarfile.TarError, EOFError, OSError, KeyError, ValueError):
        return False


@contextmanager
def _scratch(settings: Settings | None) -> Iterator[str]:
    if settings is None:
        with tempfile.TemporaryDirectory() as tmp:
            yield tmp
    else:
        with staging(settings, "verify") as tmp_path:
            yield str(tmp_path)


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


def put_back_previous_copy(settings: Settings, name: str) -> dict[str, Any]:
    """Make a kept previous-data folder the current data again (the current data is backed up).

    The way back from an interrupted or unwanted restore: the folder is swapped in with the same
    journalled renames as a restore, after a safety backup of what is current now.
    """
    match = next((p for p, _ in previous_copies(settings) if p.name == name), None)
    if match is None:
        raise BackupError("no such previous-data folder")
    if not (match / DB_REL).is_file():
        raise BackupError("that folder holds no Personal OS database")
    safety = create_backup(settings, label="before-put-back")
    aside = _free_name(
        settings.local_data_dir.with_name(f"{settings.local_data_dir.name}.pre-restore-{_stamp()}")
    )
    _swap_in(settings, match, aside, staged=False)
    return _after_swap(settings, None, safety.path, aside)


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
