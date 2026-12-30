"""Backup, restore and export for LOCAL_DATA_DIR.

A backup is a ``.tar.gz`` containing a consistent SQLite snapshot (via the
online backup API, safe while the app runs), every other private file except
caches/backups/exports, and a ``manifest.json`` with SHA-256 checksums that
restore verifies before touching anything.
"""

from __future__ import annotations

import base64
import errno
import filecmp
import hashlib
import io
import json
import logging
import os
import re
import shutil
import socket
import sqlite3
import stat
import tarfile
import tempfile
import threading
import time
from collections.abc import Callable, Iterator, Mapping
from contextlib import closing, contextmanager, suppress
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
from pathlib import Path, PurePosixPath
from typing import Any, Literal

from ppos import __version__
from ppos.infrastructure import data_lock, folders, scratch
from ppos.infrastructure.backup_crypto import (
    BackupCryptoError,
    decrypt_file,
    encrypt_file,
    is_encrypted,
    opens_to,
)
from ppos.infrastructure.config import DATA_SUBDIRS, Settings, ensure_data_dir
from ppos.infrastructure.db import (
    DatabaseInUseError,
    close_connections,
    connect,
    out_of_room,
    swapping,
)
from ppos.infrastructure.leftovers import clean, forget_old_titles, needs_cleaning
from ppos.infrastructure.migrations import current_version
from ppos.infrastructure.restore_count import (
    RESTORE_EPOCH_FILE,
    raise_restore_epoch,
    read_restore_epoch,
    set_restore_epoch,
)
from ppos.infrastructure.scratch import name_in_use, process_alive, process_tag
from ppos.infrastructure.unused_record import RECORD as UNUSED_RECORD
from ppos.infrastructure.vault_store import live_vault_kept
from ppos.infrastructure.wal import fold_log, keep_damaged_log
from ppos.shared.errors import PposError

EXCLUDED_TOP_LEVEL = {"backups", "cache", "exports"}
# The top-level entries of a data folder that are this app's own (what ``ensure_data_dir`` and the
# stores create). A backup carries only these, and a restore swaps only these (and whatever an older
# archive brings): anything else at the root (``lost+found``, ``.Trash-0``, someone's file on a
# shared volume) is not ours to copy or to move.
OWN_TOP_LEVEL = frozenset({*DATA_SUBDIRS, "README.txt", "note-files", "DEMO"})
# Credentials of THIS install. A backup never carries them, and a restore keeps the live ones:
# otherwise restoring (or losing) a backup would bring revoked browsers back and put the API
# token on a disk copy.
# The set-up of the copies in a second place (B-084) is this computer's too: a folder on it and the
# keys to write there. Restoring an older state must not switch it off or point it elsewhere.
COPY_FILES = ("config/backup-copy.json", "config/backup-copy-state.json")
LIVE_SECRETS = (
    *COPY_FILES,
    *(f"{name}.tmp" for name in COPY_FILES),  # left by a crash in the middle of saving them
    "config/api_token",
    "config/devices.json",
    "config/install_id",  # names the device cookie: it goes with the device list
    "config/pairing_codes.json",
    scratch.PLACES_FILE,  # where this computer's scratch folders are (B-165)
    f"{scratch.PLACES_FILE}.tmp",
    "config/server.json",
    data_lock.LOCK_FILE,  # who works in this data folder now
    "config/vault_attempts",  # wrong passphrases tried on this computer
    "config/vault_attempts.tmp",
    "config/vault_cost",  # how costly this computer's vault files are (age_cipher.py)
)
IMPORT_RECORD = "import/ledger.json"  # import_ledger.py
MANIFEST = "manifest.json"
DB_REL = "db/ppos.sqlite3"
PARTIAL = ".partial"
VAULT_SYNC_DIR = "vault-sync"  # the vault's Git repository of this computer (vault_git.py)
VAULT_DIR = "vault"  # passwords and keys: always encrypted, also inside a plain backup


class BackupError(PposError):
    pass


class DamagedDatabaseError(BackupError):
    """The live database is damaged, empty or gone: a backup of it would only look like one."""


class DatabaseNotOpenError(BackupError):
    """The live database cannot be opened now (permissions, busy, full disk)."""


class LostDatabaseError(BackupError):
    """There were data here, and the database is gone. Never start with an empty one instead."""


# What a backup does with a damaged database. "refuse": backups the app makes by itself, because
# older ones are deleted after them. "keep": the safety backup before a restore, which is how a
# damaged database is repaired, so it takes the file as it is. "unchecked": all others.
Damaged = Literal["refuse", "keep", "unchecked"]


@dataclass(frozen=True)
class BackupInfo:
    path: Path
    files: int
    schema_version: int
    created_at: str
    raw_database: bool = False  # it could not be read, so the bare file was taken as it was


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


# Scratch and swap folders normally sit beside the data folder (same filesystem, so a swap is a
# rename). Where the data folder is a mount point (a Docker bind mount, an external disk) or its
# parent is not writable (the container's "/"), they sit INSIDE it instead, under these names.
# Backups never include them, start-up removes what a crash left, and the swap moves the
# folder's CONTENTS (still renames, still journalled) because a mount point cannot be renamed.
STAGING_PREFIX = ".staging-"
PREVIOUS_PREFIX = ".pre-restore-"
INNER_JOURNAL = ".restore-journal.json"


PREVIOUS_MARKER = ".ppos-previous.json"  # inside a kept previous-data folder: its safety backup


def _internal_name(name: str) -> bool:
    return name.startswith(
        (STAGING_PREFIX, PREVIOUS_PREFIX, INNER_JOURNAL, PREVIOUS_MARKER, RESTORE_EPOCH_FILE)
    )


def _parent_writable(parent: Path) -> bool:
    return os.access(parent, os.W_OK | os.X_OK)


def swaps_contents(settings: Settings) -> bool:
    """True when the data folder cannot be renamed: a mount point, or its parent is read-only."""
    root = settings.local_data_dir
    if not root.is_dir():
        return False
    return os.path.ismount(root) or not _parent_writable(root.parent)


def explain_os_error(exc: OSError, what: str = "the backup") -> str:
    """A readable sentence for the errors people actually meet (a full disk, no permission)."""
    code = exc.errno
    where = f" ({exc.filename})" if exc.filename else ""
    if code == errno.ENOSPC:
        return (
            f"There is not enough free disk space for {what}. Free some space, or delete old "
            "backups in Settings, then try again."
        )
    if code in (errno.EACCES, errno.EPERM, errno.EROFS):
        return (
            f"Personal OS is not allowed to write {what}{where}: permission denied or a "
            "read-only folder. Check the permissions of the data folder (or its volume)."
        )
    if code in (errno.EBUSY, errno.EXDEV):
        return (
            f"The data folder could not be swapped{where} ({exc.strerror}); "
            "your data was left as it was."
        )
    return f"Could not write {what}{where}: {exc.strerror or exc}."


def stage_dir(settings: Settings, kind: str) -> Path:
    """A private (0700) scratch folder: beside the data folder (same filesystem) or, when that is
    impossible (see ``swaps_contents``), inside it. ``PPOS_STAGING_DIR`` can move the scratch of
    backups and decryption elsewhere; a restore's staging must stay on the data's filesystem.

    Plaintext copies of your data never go to the system temp folder (often tmpfs, shared and
    not cleaned after a crash); ``recover_interrupted_restore`` removes what a crash left.
    """
    root = settings.local_data_dir
    kind_by = f"{kind}-{process_tag(os.getpid())}-"  # who is at work: see ``name_in_use``
    try:
        base = scratch.configured()
        if base is not None and kind != "restore-new":
            base.mkdir(parents=True, exist_ok=True)
            scratch.remember(settings)  # before anything lands there
            return Path(tempfile.mkdtemp(prefix=f"{scratch.PREFIX}{kind_by}", dir=base))
        if swaps_contents(settings):
            return Path(tempfile.mkdtemp(prefix=f"{STAGING_PREFIX}{kind_by}", dir=root))
        parent = root.parent
        parent.mkdir(parents=True, exist_ok=True)
        return Path(tempfile.mkdtemp(prefix=f"{_tmp_prefix(settings)}{kind_by}", dir=parent))
    except OSError as exc:
        raise BackupError(explain_os_error(exc, "temporary files for the backup")) from exc


def _tmp_prefix(settings: Settings) -> str:
    return f".{settings.local_data_dir.name}.tmp-"


@contextmanager
def staging(settings: Settings, kind: str) -> Iterator[Path]:
    path = stage_dir(settings, kind)
    if path.name.startswith(scratch.PREFIX):  # in PPOS_STAGING_DIR: see ``scratch``
        with scratch.held(settings, path):
            yield path
        return
    try:
        yield path
    finally:
        shutil.rmtree(path, ignore_errors=True)


def create_backup(
    settings: Settings,
    label: str = "manual",
    dest_dir: Path | None = None,
    passphrase: str | None = None,
    damaged: Damaged = "unchecked",
    check: bool = False,
) -> BackupInfo:
    """``check``: read the finished file back and compare it before it counts as a backup."""
    return _create_backup_file(settings, label, dest_dir, passphrase, damaged, check)


def _create_backup_file(
    settings: Settings,
    label: str = "manual",
    dest_dir: Path | None = None,
    passphrase: str | None = None,
    damaged: Damaged = "unchecked",
    check: bool = False,
) -> BackupInfo:
    """Write a verified archive; with a passphrase it is encrypted (AES-256-GCM, Argon2id).

    The archive is written to a ``.partial`` file (0600) and renamed only when complete, so a
    crash never leaves something that looks like a backup but is cut short.
    """
    try:
        if passphrase is None and not check:
            return _create_whole_backup(settings, label, dest_dir, False, damaged)
        plain = _create_whole_backup(settings, label, dest_dir, True, damaged)
        final = plain.path.with_name(plain.path.name[: -len(PARTIAL)])
        partial = final.with_name(f"{final.name}.enc{PARTIAL}")
        try:
            if check and not _reads_back(plain.path):
                raise BackupError(_NOT_THE_SAME)
            if passphrase is None:
                plain.path.replace(final)
                return replace(plain, path=final)
            with staging(settings, "encrypt"):  # says that this process is at work
                encrypt_file(plain.path, partial, passphrase)
            _sync(partial)
            if check:
                _forget_file(partial)
                if not opens_to(partial, passphrase, _sha256(plain.path)):
                    raise BackupError(_NOT_THE_SAME)
            final = final.with_name(final.name + ".enc")
            partial.replace(final)
        finally:
            plain.path.unlink(missing_ok=True)  # never leave the unencrypted archive behind
            partial.unlink(missing_ok=True)
        return replace(plain, path=final)
    except OSError as exc:  # a full disk or a read-only folder: say so, never a bare 500
        raise BackupError(explain_os_error(exc)) from exc


_NOT_THE_SAME = (
    "The backup was not the same when it was read back, so it was thrown away. Older backups were "
    "kept. The disk may be failing: try again, and keep a copy in a second place."
)


def _forget_file(path: Path) -> None:
    with path.open("rb") as fh:
        forget_cached(fh.fileno())


def _reads_back(archive: Path) -> bool:
    _forget_file(archive)
    return archive_is_good(archive)


def _sync(path: Path) -> None:
    # Windows' fsync (_commit) needs a handle opened for writing; read-only gives EBADF.
    flags = os.O_RDONLY if os.name == "posix" else os.O_RDWR | getattr(os, "O_BINARY", 0)
    fd = os.open(path, flags)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def foreign_entries(root: Path) -> list[str]:
    """Top-level entries of the data folder that are not this app's (so a backup skips them)."""
    try:
        return sorted(
            p.name
            for p in root.iterdir()
            if p.name not in OWN_TOP_LEVEL and not _internal_name(p.name)
        )
    except OSError:
        return []


def _refuse_links(vault: Path) -> None:
    """A backup must never leave the passwords out without a word."""
    for path in (vault, *(vault.rglob("*") if not vault.is_symlink() else ())):
        if path.is_symlink():
            raise BackupError(
                f"“{path.name}” in the password vault is a link, so its passwords would be missing "
                "from the backup. Put the real file or folder there, then try again."
            )


def _data_files(root: Path) -> list[Path]:
    """Files a backup carries: only the app's own top-level items (``OWN_TOP_LEVEL``), not caches,
    backups, exports, the database (snapshotted apart), nor scratch and previous-data folders kept
    inside the data folder. Foreign entries (``.Trash-0``, ``lost+found``) are skipped."""
    found: list[Path] = []
    for top in sorted(root.iterdir()):
        if top.name in EXCLUDED_TOP_LEVEL or top.name == "db" or _internal_name(top.name):
            continue
        if top.name not in OWN_TOP_LEVEL:
            continue
        if top.name == VAULT_DIR:
            _refuse_links(top)
        if top.is_symlink():
            continue
        if top.is_file():
            found.append(top)
            continue
        if not top.is_dir():
            continue

        def unreadable(exc: OSError, top_name: str = top.name) -> None:
            # os.walk (like rglob) skips a folder it cannot open without a word. A backup that
            # silently leaves a folder out would later be restored over the live copy.
            where = Path(exc.filename).relative_to(root).as_posix() if exc.filename else top_name
            raise BackupError(
                f"Personal OS could not read the folder “{where}” in your data folder "
                f"({exc.strerror or exc}), so its files cannot be backed up. Check the folder's "
                "permissions (was it created by another user, or by running as administrator?)."
            ) from exc

        for dirpath, dirnames, filenames in os.walk(top, onerror=unreadable):
            dirnames.sort()
            for name in sorted(filenames):
                path = Path(dirpath) / name
                if top.name == VAULT_DIR and name.startswith("."):
                    continue  # its lock and temporary files: they come and go during a save
                if path.is_file() and not path.is_symlink():
                    found.append(path)
    return found


# ------------------------------------------------------------- what only a moved-aside folder has
# A backup carries the app's own regular files. Whatever else the owner keeps in the data folder is
# only in the folder a restore moves aside: it goes back into the live folder (by rename, never over
# anything), and a folder that still holds something of its own is not deleted.
_VAULT_TEMP = re.compile(r"\.lock|\.tmp-[0-9a-f]{16}")  # vault_store.py


def _remade_by_the_app(rel: str) -> bool:
    first, name = rel.split("/", 1)[0], rel.rsplit("/", 1)[-1]
    return (
        first == "cache"
        or rel == IMPORT_RECORD  # of the data it was made with: an import can be done again
        or first.startswith(STAGING_PREFIX)
        or rel in (RESTORE_EPOCH_FILE, PREVIOUS_MARKER, INNER_JOURNAL, f"{INNER_JOURNAL}.tmp")
        or rel in (f"{DB_REL}-wal", f"{DB_REL}-shm", f"{DB_REL}-journal")
        or (first == VAULT_DIR and _VAULT_TEMP.fullmatch(name) is not None)
    )


def _in_backup(rel: str, path: Path, files: Mapping[str, str] | None) -> bool:
    """Is this regular file in the backup with the list ``files``? None: would a backup take it?"""
    top = rel.split("/", 1)[0]
    if top not in OWN_TOP_LEVEL or top in EXCLUDED_TOP_LEVEL or path.is_symlink():
        return False
    if (top == VAULT_DIR and path.name.startswith(".")) or not path.is_file():
        return False
    if files is None or (rel == DB_REL and rel in files):  # its copy, not the file itself
        return True
    return rel in files and files[rel] == _sha256(path)


def _holds_backed(folder: Path, rel: str, files: Mapping[str, str] | None) -> bool:
    for path in folder.iterdir():
        inner = f"{rel}/{path.name}"
        if inner == IMPORT_RECORD:  # stays behind, so its folder is not moved as a whole
            return True
        if path.is_dir() and not path.is_symlink():
            if _holds_backed(path, inner, files):
                return True
        elif _in_backup(inner, path, files):
            return True
    return False


def _same(one: Path, other: Path) -> bool:
    if one.is_symlink() or other.is_symlink():
        return one.is_symlink() and other.is_symlink() and one.readlink() == other.readlink()
    return one.is_file() and other.is_file() and filecmp.cmp(one, other, shallow=False)


def only_in(
    folder: Path, root: Path, files: Mapping[str, str] | None = None, *, move: bool = False
) -> list[str]:
    """What only ``folder`` holds: not the same in ``root``, not the app's to make again, and not in
    the backup with the list ``files`` (None: what a backup never takes). With ``move`` what has no
    namesake in ``root`` goes there first. Nothing is ever deleted or written over, links are moved
    as links, and a mounted disk is not looked into."""
    base = folder.resolve()
    # the folder itself may be mounted over; what a link leads to may well be a disk of its own
    mount = folders.mount_of(base if folder.is_symlink() else base.parent)
    left: list[str] = []

    def walk(rel: str) -> None:
        try:
            names = sorted(p.name for p in (base / rel).iterdir())
        except OSError:
            left.append(rel or ".")
            return
        for name in names:
            item = f"{rel}/{name}" if rel else name
            source, target = base / item, root / item
            try:
                info = source.lstat()
                if not stat.S_ISLNK(info.st_mode) and _remade_by_the_app(item):
                    continue
                there = os.path.lexists(target)
                if stat.S_ISDIR(info.st_mode):
                    if mount is None or folders.mount_of(source) != mount:
                        left.append(item)
                    elif not there and not _holds_backed(source, item, files):
                        put(item, source, target)
                    elif there and (target.is_symlink() or not target.is_dir()):
                        left.append(item)
                    else:
                        walk(item)
                elif _in_backup(item, source, files):
                    continue
                elif there:  # this install's credentials were kept in the live folder
                    if item not in LIVE_SECRETS and not _same(source, target):
                        left.append(item)
                else:
                    put(item, source, target)
            except OSError:
                left.append(item)

    def put(item: str, source: Path, target: Path) -> None:
        if not move:
            left.append(item)
            return
        target.parent.mkdir(parents=True, exist_ok=True)
        source.rename(target)

    walk("")
    return left


_STAYS = "The folder with your previous data stays at"


def _say_kept(folder: Path, names: list[str], notes: list[str] | None) -> None:
    if names and notes is not None:
        shown = ", ".join(names[:5]) + (" …" if len(names) > 5 else "")
        notes.append(
            f"{_STAYS} {folder}: it holds files of yours that could not be put back ({shown})."
        )


def space_for_backup(settings: Settings) -> int:
    """At most this much free space for one more backup: its copy of the database, cleaning that
    copy, and the archive."""
    db = settings.db_path.stat().st_size if settings.db_path.exists() else 0
    others = sum(p.stat().st_size for p in _data_files(settings.local_data_dir))
    return 4 * db + others


def carried_files(root: Path) -> list[Path]:
    """The files of a data folder that a backup carries (the database is apart)."""
    return _data_files(root)


def forget_cached(fd: int) -> None:
    """Ask the system to read the file from the disk next time, not from memory (best effort)."""
    if hasattr(os, "posix_fadvise"):
        with suppress(OSError):
            os.posix_fadvise(fd, 0, 0, os.POSIX_FADV_DONTNEED)


def _members(tar: tarfile.TarFile) -> Iterator[tuple[str, bytes]]:
    for member in tar:
        fh = tar.extractfile(member)
        digest = hashlib.sha256()
        if fh is not None:
            for block in iter(lambda fh=fh: fh.read(1 << 20), b""):  # type: ignore[misc]
                digest.update(block)
        yield member.name, digest.digest()


def archive_is_good(archive: Path) -> bool:
    """Every file named in the archive's list is in it and matches its check sum."""
    try:
        with tarfile.open(archive, "r:gz") as tar:
            fh = tar.extractfile(MANIFEST)
            want: dict[str, str] = json.loads(fh.read())["files"] if fh else {}
        with tarfile.open(archive, "r:gz") as tar:
            have = {name: digest.hex() for name, digest in _members(tar)}
        return bool(want) and all(have.get(name) == digest for name, digest in want.items())
    except (tarfile.TarError, EOFError, OSError, KeyError, ValueError, TypeError):
        return False


def _clean_snapshot(dst: sqlite3.Connection) -> None:
    """A database from before ``secure_delete`` that is not cleaned yet: a new backup must not carry
    what is left of locked text. A backup that cannot be cleaned is still better than none."""
    try:
        forget_old_titles(dst)
        if needs_cleaning(dst):
            clean(dst)
    except sqlite3.Error as exc:  # an empty or damaged database is for the caller to judge
        logging.getLogger("ppos.backup").warning(
            "leftovers of locked text could not be removed from the backup: %s", exc
        )


def _snapshot(db: Path, snap: Path, damaged: Damaged) -> tuple[int, bool]:
    """Copy the live database to ``snap``; returns its schema version and whether only the bare
    file could be taken. The check runs on the copy, so nothing waits for it to use the data."""
    if not db.exists():  # opening it would make an empty one
        raise DamagedDatabaseError(_DAMAGED_DATABASE)
    try:
        with (
            closing(connect(db)) as src,
            closing(sqlite3.connect(snap, isolation_level=None)) as dst,
        ):
            src.backup(dst)
            _clean_snapshot(dst)
            version = current_version(dst)
            if damaged == "refuse" and (
                version < 1 or dst.execute("PRAGMA integrity_check(1)").fetchone()[0] != "ok"
            ):
                raise DamagedDatabaseError(_DAMAGED_DATABASE)
            return version, False
    except sqlite3.OperationalError as exc:  # says nothing about what is in the database
        if out_of_room(exc, [db.parent, snap.parent]):
            raise BackupError(explain_os_error(OSError(errno.ENOSPC, "full"))) from exc
        raise DatabaseNotOpenError(
            f"Personal OS could not read the database {db} ({exc}). Check the permissions of this "
            "file and its folder, and that it is a file, then try again."
        ) from exc
    except sqlite3.DatabaseError as exc:
        if damaged != "keep":
            raise DamagedDatabaseError(_DAMAGED_DATABASE) from exc
        shutil.copyfile(db, snap)
        return 0, True


_DAMAGED_DATABASE = (
    "The database on this computer is damaged, so no backup was made. Older backups were kept."
)


def lost_database(settings: Settings) -> str | None:
    """What to say when the database is gone although there was one: its file is missing, empty or
    has no tables, but there are backups, or copies in a second place were set up. A new, empty
    database would look normal, and its daily backups would push out the good ones."""
    if not (list_backups(settings) or (settings.local_data_dir / COPY_FILES[0]).exists()):
        return None
    db = settings.db_path
    if db.exists():
        if not db.is_file():
            return None  # another problem, which opening it will say
        try:
            with closing(sqlite3.connect(db)) as conn:
                # the table of versions alone does not count: asking a missing file for its version
                # (a page does, every few seconds) makes a new file with just that table
                tables = conn.execute(
                    "SELECT count(*) FROM sqlite_master"
                    " WHERE name NOT LIKE 'sqlite_%' AND name != 'schema_migrations'"
                ).fetchone()[0]
                if tables:
                    return None
        except sqlite3.DatabaseError:
            return None
    where = [settings.local_data_dir]
    if not settings.backups_dir.resolve().is_relative_to(settings.local_data_dir.resolve()):
        where.append(settings.backups_dir)
    folders = " and ".join(f"“{p}”" for p in where)
    return (
        f"The database {db} is missing or empty, but there are backups of your data. Nothing was "
        "changed, and no empty database was made in its place.\n"
        "  To get your data back: ppos restore <file> --force, with the newest good backup from "
        f"“{settings.backups_dir}” or a copy from your second place.\n"
        f"  To start empty on purpose: rename {folders}; a new folder is made at the next start, "
        "and your old backups stay safe under the new name.\n"
        "  (If you start the app with --data-dir, use it here too: ppos --data-dir "
        f'"{settings.local_data_dir}" restore <file> --force)'
    )


PICTURE_FOLDERS = ("note-files", "boards")


class _MovedError(BackupError):
    """A picture was moved (encrypted, or put back in the open) while the backup was made."""


def _create_whole_backup(
    settings: Settings,
    label: str,
    dest_dir: Path | None,
    keep_partial: bool,
    damaged: Damaged,
) -> BackupInfo:
    for _ in range(4):
        try:
            return _create_backup(settings, label, dest_dir, keep_partial, damaged)
        except _MovedError:
            time.sleep(0.2)
    return _create_backup(settings, label, dest_dir, keep_partial, damaged)


def _is_picture(root: Path, path: Path) -> bool:
    return path.relative_to(root).parts[0] in PICTURE_FOLDERS


def _create_backup(
    settings: Settings,
    label: str = "manual",
    dest_dir: Path | None = None,
    keep_partial: bool = False,
    damaged: Damaged = "unchecked",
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
        schema_version, bare = 0, False
        if damaged == "refuse" or settings.db_path.exists():
            snap = tmp / "ppos.sqlite3"
            schema_version, bare = _snapshot(settings.db_path, snap, damaged)
            files[DB_REL] = _sha256(snap)

        others: list[tuple[str, Path]] = []
        listed = _data_files(root)
        for path in listed:
            rel = path.relative_to(root)
            if rel.as_posix() in LIVE_SECRETS:
                continue
            try:
                if rel.parts[0] == VAULT_DIR:
                    # A save can replace the vault between the checksum and the archive: copy first.
                    copy = tmp / f"vault-{len(others)}"
                    shutil.copyfile(path, copy)
                    copy.chmod(0o600)
                    path = copy
                others.append((rel.as_posix(), path))
                files[rel.as_posix()] = _sha256(path)
            except OSError as exc:  # reading OUR file failed: not a write problem, say which file
                if isinstance(exc, FileNotFoundError) and _is_picture(root, path):
                    raise _MovedError("a picture was moved meanwhile: try again") from exc
                raise BackupError(
                    f"Personal OS could not read “{rel.as_posix()}” in your data folder "
                    f"({exc.strerror or exc}), so it cannot be backed up. Check that file's "
                    "permissions (was it created by another user, or by running as administrator?)."
                ) from exc

        manifest: dict[str, Any] = {
            "format": 1,
            "app_version": __version__,
            "schema_version": schema_version,
            "created_at": datetime.now(timezone.utc).isoformat(),
            "label": label,
            "files": files,
            "skipped": foreign_entries(root),  # not this app's: left out on purpose
        }
        try:
            fd = os.open(
                partial, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_BINARY", 0), 0o600
            )
            # gzip level 6, not Python's 9: that takes much longer for a file hardly any smaller
            with (
                os.fdopen(fd, "wb") as raw,
                tarfile.open(fileobj=raw, mode="w:gz", compresslevel=6) as tar,
            ):
                data = json.dumps(manifest, indent=2).encode()
                info = tarfile.TarInfo(MANIFEST)
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
                if DB_REL in files:
                    tar.add(tmp / "ppos.sqlite3", arcname=DB_REL)
                for rel_name, path in others:
                    try:
                        tar.add(path, arcname=rel_name)
                    except FileNotFoundError as exc:
                        if rel_name.split("/")[0] in PICTURE_FOLDERS:
                            raise _MovedError("a picture was moved meanwhile: try again") from exc
                        raise
            # one that was on its way while the folders were listed may be in neither list
            new = [p for p in set(_data_files(root)) - set(listed) if _is_picture(root, p)]
            if any(p.suffix != ".part" for p in new):
                raise _MovedError("pictures were added or moved meanwhile: try again")
            _sync(partial)
            if keep_partial:
                return BackupInfo(partial, len(files), schema_version, manifest["created_at"])
            partial.replace(out)
        except BaseException:
            partial.unlink(missing_ok=True)
            raise
    return BackupInfo(out, len(files), schema_version, manifest["created_at"], bare)


def clean_partial_backups(settings: Settings, older_than_seconds: float = 60.0) -> int:
    """Remove ``.partial`` files a crash left in the backups folder (never listed as backups)."""
    removed = 0
    if settings.backups_dir.is_dir():
        now = datetime.now(timezone.utc).timestamp()
        for p in settings.backups_dir.glob(f"ppos-*{PARTIAL}"):
            try:
                # 0 means "any age": Windows' clock can read a fresh file's mtime as just after now
                if p.is_file() and (
                    older_than_seconds <= 0 or now - p.stat().st_mtime >= older_than_seconds
                ):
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
    safety: bool = False  # made before a restore or put-back (the way back)


SAFETY_LABELS = ("before-restore", "before-put-back")
SAFETY_KEEP_NEWEST = 3  # the newest safety backups are never offered for clean-up
SAFETY_KEEP_DAYS = 30  # ...and none younger than this
SAFETY_WARN_BYTES = (
    1024**3
)  # together bigger than this: Settings says so (they are never deleted by themselves)


def _is_safety_name(name: str) -> bool:
    return any(f"-{label}.tar.gz" in name for label in SAFETY_LABELS)


def backup_kind(name: str) -> str:
    """``automatic``, ``before-restore``, ``before-put-back`` or ``manual``."""
    for label in SAFETY_LABELS:
        if f"-{label}.tar.gz" in name:
            return label
    return "automatic" if f"-{AUTO_LABEL}.tar.gz" in name else "manual"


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
                        _is_safety_name(p.name),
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
    # whole or not at all: on a full disk the old choice stays
    _write_journal(settings.backups_dir / AUTO_FILE, {"enabled": enabled, "keep": keep})
    return auto_settings(settings)


def _automatic(settings: Settings, now: datetime | None = None) -> list[BackupFile]:
    """The automatic backups, newest first, without those "from the future" (made while the clock
    was wrong): they count for nothing, and stay, until their date has come."""
    soon = (now or datetime.now(timezone.utc)) + timedelta(minutes=5)
    return [b for b in list_backups(settings) if b.automatic and b.created_at <= soon]


def auto_backups_beyond(settings: Settings, keep: int) -> int:
    """How many automatic backups keeping only ``keep`` would delete."""
    return max(0, len(_automatic(settings)) - keep)


def prune_auto_backups(settings: Settings, keep: int) -> int:
    """Delete the oldest automatic backups beyond ``keep``; manual ones are never touched. Only
    after the person agreed to a lower number: the daily backup takes ``_make_room``."""
    old = _automatic(settings)[keep:]
    for b in old:
        (settings.backups_dir / b.name).unlink(missing_ok=True)
    return len(old)


def old_safety_backups(settings: Settings, now: datetime | None = None) -> list[BackupFile]:
    """Safety backups the person MAY choose to clean up: older than ``SAFETY_KEEP_DAYS`` and not
    among the newest ``SAFETY_KEEP_NEWEST``. Nothing deletes them by itself."""
    now = now or datetime.now(timezone.utc)
    safety = [b for b in list_backups(settings) if b.safety]
    return [
        b
        for b in safety[SAFETY_KEEP_NEWEST:]
        if now - b.created_at > timedelta(days=SAFETY_KEEP_DAYS)
    ]


def prune_safety_backups(settings: Settings, now: datetime | None = None) -> int:
    """Delete the old safety backups of ``old_safety_backups`` - ONLY when the person asked for it.

    A safety backup holds the data a restore replaced; after several restores in a row the real
    work may be in the oldest one. So neither keep-N, the daily backup nor a restore calls this:
    Settings lists them and asks first.
    """
    old = old_safety_backups(settings, now)
    for b in old:
        (settings.backups_dir / b.name).unlink(missing_ok=True)
    return len(old)


def prune_backups(settings: Settings, keep: int) -> int:
    """Keep-N: automatic backups beyond ``keep``. Your own manual backups and every safety backup
    (made before a restore) are never deleted by this."""
    return prune_auto_backups(settings, keep)


def delete_backup(settings: Settings, name: str) -> None:
    """Delete one listed backup file (any kind: the person asked for exactly this one)."""
    try:
        backup_path(settings, name).unlink()
    except OSError as exc:
        raise BackupError(explain_os_error(exc, "that backup")) from exc


def _make_room(settings: Settings, keep: int, made: BackupInfo, now: datetime) -> None:
    """After one automatic backup: the oldest one goes if there are more than ``keep``. Only ever
    one, so no mistake anywhere else can empty the history in one go."""
    others = [b for b in _automatic(settings, now) if b.name != made.path.name]
    if len(others) >= keep:
        (settings.backups_dir / others[-1].name).unlink(missing_ok=True)


@contextmanager
def _only_process(path: Path) -> Iterator[bool]:
    """False when another process (or thread) holds this lock file now."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a") as fh:
        try:
            import fcntl

            fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)  # a killed process lets go too
        except BlockingIOError:
            yield False
            return
        except (ImportError, OSError):
            pass  # Windows, or a file system without locks
        yield True


def auto_backup_if_due(settings: Settings, now: datetime | None = None) -> BackupInfo | None:
    """Daily automatic backup (unencrypted — it has no passphrase to use), then prune."""
    cfg = auto_settings(settings)
    if not cfg["enabled"]:
        return None
    if not settings.db_path.exists() and not any(b.automatic for b in list_backups(settings)):
        return None  # a new, still empty data folder
    with _only_process(settings.local_data_dir / "cache" / "auto-backup.lock") as mine:
        if not mine:
            return None  # it is being made
        now = now or datetime.now(timezone.utc)
        last = next(iter(_automatic(settings, now)), None)
        if last and now - last.created_at < timedelta(hours=AUTO_EVERY_HOURS):
            return None
        info = create_backup(settings, label=AUTO_LABEL, damaged="refuse")  # or nothing is deleted
        _make_room(settings, cfg["keep"], info, now)
        return info


_AUTO_RETRY_AFTER = timedelta(minutes=15)


class AutoBackup:
    """The daily automatic backup of one workspace, and its last failure.

    The failure is kept in memory only (a restart tries again at once). It is shown in Settings and
    through /api/health, so a backup that quietly stopped working is noticed."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._gate = threading.Lock()  # one at a time: an extra one pushes out an older one
        self.problem: dict[str, str] | None = None

    def clear(self) -> None:
        """A backup worked or space was freed: the failure is out of date, the next look retries."""
        self.problem = None

    def run_if_due(self) -> dict[str, str] | None:
        """``auto_backup_if_due`` that never raises: a failure is remembered (and returned) instead,
        and retried at most every 15 minutes so a full disk is not hammered on every page load.
        Requests that arrive while one runs do not start another."""
        if not self._gate.acquire(blocking=False):
            return self.problem
        try:
            return self._run_if_due()
        finally:
            self._gate.release()

    def _run_if_due(self) -> dict[str, str] | None:
        now = datetime.now(timezone.utc)
        problem = self.problem
        if problem and now - datetime.fromisoformat(problem["at"]) < _AUTO_RETRY_AFTER:
            return problem
        try:
            auto_backup_if_due(self._settings)
            self.problem = None
        except Exception as exc:
            message = str(exc) if isinstance(exc, BackupError) else explain_os_error_any(exc)
            self.problem = {"message": f"Automatic backup failed: {message}", "at": now.isoformat()}
            logging.getLogger("ppos.backup").warning("automatic backup failed", exc_info=True)
        return self.problem


def explain_os_error_any(exc: Exception) -> str:
    return explain_os_error(exc) if isinstance(exc, OSError) else f"{type(exc).__name__}: {exc}"


def _safe_members(tar: tarfile.TarFile) -> list[tarfile.TarInfo]:
    members = []
    for m in tar.getmembers():
        p = PurePosixPath(m.name)
        if p.is_absolute() or ".." in p.parts or not (m.isfile() or m.isdir()):
            raise BackupError(f"unsafe archive member: {m.name}")
        members.append(m)
    return members


@contextmanager
def plain_archive(
    archive: Path, passphrase: str | None, settings: Settings | None = None
) -> Iterator[Path]:
    """The archive itself, or a temporary decrypted copy (0600, in a private folder, deleted)."""
    with archive.open("rb") as fh:  # what a sync program leaves before the content has arrived
        if not fh.read(4096).strip(b"\0"):
            raise BackupError("the file is empty or damaged, or it is not fully downloaded yet")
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
    with plain_archive(archive, passphrase, settings) as plain:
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
    before_swap: Callable[[], str | None] | None = None,
    notes: list[str] | None = None,
) -> Path | None:
    """``notes`` receives what the person has to be told.

    ``before_swap`` runs once the archive is verified and nothing has changed yet (the
    in-app restore takes its safety backup there, so a corrupt file costs nothing). Raises the
    restore epoch, so the command line and the app behave alike."""
    was = read_restore_epoch(settings.local_data_dir)  # the swap may take the old file along
    # before anything opens the live database: opening it may empty a damaged log
    damaged = _keep_log(settings.db_path) if force else None
    with plain_archive(archive, passphrase, settings) as plain:
        aside = _restore_backup(settings, plain, force=force, before_swap=before_swap, notes=notes)
    raise_restore_epoch(settings.local_data_dir, was + 1)
    if damaged and aside is not None and notes is not None:
        notes.append(_damaged_note("you had until now", aside / "db" / damaged))
    if aside is not None:
        _say_kept(aside, only_in(aside, settings.local_data_dir), notes)
    return aside


def _keep_log(db: Path) -> str | None:
    try:
        return keep_damaged_log(db)
    except OSError as exc:
        raise BackupError(
            f"{explain_os_error(exc, 'a copy of a damaged database log')} Nothing was changed."
        ) from exc


def _damaged_note(which: str, kept: Path) -> str:
    return (
        f"The log is damaged in the database {which}: some of its newest changes could not be "
        f"read and are not in it. A copy of the log is kept at {kept}."
    )


# ---------------------------------------------------------------- crash-safe swap
# Replacing the data folder is two renames: the live folder moves aside, the verified new one
# takes its place. Both folders are siblings on the same filesystem (a rename, never a copy), and
# a journal beside the data folder says where each one is, so a crash at ANY point is resolved
# on the next start: if the new folder is not yet live the old data is put back, otherwise the
# restore is completed. Nothing is ever deleted by that recovery.
NOTICE_FILE = "restore-notice.json"


def _outer_journal(settings: Settings) -> Path:
    root = settings.local_data_dir
    return root.parent / f".{root.name}.restore-journal.json"


def journal_path(settings: Settings) -> Path:
    """Where the swap journal is written: beside the data folder, or inside it when the folder
    cannot be renamed (then the journal is one of the items the swap leaves in place)."""
    if swaps_contents(settings):
        return settings.local_data_dir / INNER_JOURNAL
    return _outer_journal(settings)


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


def _write_journal(path: Path, data: dict[str, Any]) -> None:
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


def _carry_vault_sync(aside: Path, root: Path) -> None:
    """The live vault stays the current one, and so does its copy in a Git repository: this
    computer's set-up, which no backup carries (docs/specs/vault.md, section 15)."""
    old, new = aside / VAULT_SYNC_DIR, root / VAULT_SYNC_DIR
    if old.is_dir() and not old.is_symlink() and not new.exists():
        with suppress(OSError):  # it can be set up again: no reason to undo a restore
            old.rename(new)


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


def _finish_swap(
    settings: Settings, aside: Path, leftover: Path | None = None, *, scratch: bool = True
) -> None:
    """``leftover``: the emptied new folder of a contents swap. Unless it is scratch of ours it
    is removed only when it is really empty."""
    root = settings.local_data_dir
    data_lock.drop_second_name(root, aside)
    _carry_backups(aside, root)
    _carry_vault_sync(aside, root)
    try:
        only_in(aside, root, move=True)  # the owner's own files; what cannot go stays there
    except OSError:
        logging.getLogger("ppos.backup").warning("files stay in %s", aside, exc_info=True)
    if leftover is not None and leftover.exists():  # contents swap: what the new folder still holds
        _carry_backups(leftover, root)
        for folder in (leftover / "backups", leftover):
            with suppress(OSError):
                folder.rmdir()
        if scratch:
            folders.discard(leftover)
    ensure_data_dir(settings)


# begins every note about writing that failed once the folders were swapped
_SWAPPED = "The folders were swapped, but writing failed afterwards"


def _finish_after_failure(
    settings: Settings,
    jpath: Path,
    aside: Path,
    leftover: Path | None,
    exc: OSError,
    *,
    staged: bool,
    kind: str,
    notes: list[str] | None,
) -> None:
    """The new data is in place, so nothing is undone: finish, and say what is true. When even
    that cannot be written, the journal stays and the next start finishes."""
    data = "restored data" if kind == "restore" else "data you brought back"
    said = f"{_SWAPPED} ({exc.strerror or exc}): the {data} is in place. Free some disk space."
    try:
        _finish_swap(settings, aside, leftover, scratch=staged)
        jpath.with_name(jpath.name + ".tmp").unlink(missing_ok=True)
        jpath.unlink(missing_ok=True)
    except OSError:
        said += " The rest is finished at the next start."
    logging.getLogger("ppos.backup").warning("%s", said, exc_info=exc)
    if notes is not None:
        notes.append(said)


def _swap_in(
    settings: Settings,
    new_dir: Path,
    aside: Path,
    *,
    staged: bool,
    kind: str = "restore",
    safety: str | None = None,
    notes: list[str] | None = None,
) -> None:
    """``_swap_folders``, but the vault that is live now stays the current one, and the number of
    restores comes with the new data: a crash right after must not hide that there was one."""
    root = settings.local_data_dir
    if new_dir.parent != root:  # else in ``_swap_folders``: the number does not move with the items
        raise_restore_epoch(new_dir, read_restore_epoch(root) + 1)
    # before the folder is live: an app that runs beside a command-line restore may use it at once
    if kind == "restore":  # it came out of an archive, which carries no log of its database
        for stale in ("ppos.sqlite3-wal", "ppos.sqlite3-shm"):
            (new_dir / "db" / stale).unlink(missing_ok=True)
    else:
        fold_log(new_dir / DB_REL)
    fold_log(settings.db_path)  # the data moved aside: whole in its database file, if it can be
    with live_vault_kept(settings.local_data_dir, new_dir):
        _swap_folders(
            settings, new_dir, aside, staged=staged, kind=kind, safety=safety, notes=notes
        )


def _swap_folders(
    settings: Settings,
    new_dir: Path,
    aside: Path,
    *,
    staged: bool,
    kind: str,
    safety: str | None,
    notes: list[str] | None,
) -> None:
    """Make ``new_dir`` the data folder; the current one goes to ``aside``. Crash-safe.

    Normally two renames of whole folders. When ``new_dir`` sits inside the data folder (it is a
    mount point or its parent is read-only) the CONTENTS are swapped instead, item by item.
    """
    root = settings.local_data_dir
    inner = new_dir.parent == root
    jpath = root / INNER_JOURNAL if inner else _outer_journal(settings)
    journal: dict[str, Any] = {
        "version": 2,
        "mode": "contents" if inner else "folder",
        "phase": "staged",
        "kind": kind,
        "safety": safety,  # the backup made of the data that moves aside, when one was made
        "root": str(root),
        "new": str(new_dir),
        "new_is_staging": staged,
        "aside": str(aside),
        "pid": os.getpid(),
        "tag": process_tag(os.getpid()),  # numbers are used again: see ``swap_state``
        "started": datetime.now(timezone.utc).isoformat(),
    }
    if inner:
        new_items = sorted(
            p.name for p in new_dir.iterdir() if p.name != "backups"
        )  # own items only
        # Only the app's own items swap: its folders, README.txt and whatever the archive brings.
        # A foreign entry (``lost+found`` on a volume root, a trash folder, someone's file) stays
        # where it is: it may not be ours to move, and it is not data this restore replaces.
        own = {*OWN_TOP_LEVEL, *new_items}
        journal["live_items"] = sorted(
            p.name
            for p in root.iterdir()
            if p.name != "backups" and not _internal_name(p.name) and p.name in own
        )
        journal["new_items"] = new_items
        journal["restores"] = read_restore_epoch(root)  # to go back to when this is undone
    swapped = False  # the new data is in place: from then on nothing is undone
    try:
        with swapping(settings.db_path):
            _write_journal(jpath, journal)
            _checkpoint("staged")
            close_connections(settings.db_path)  # Windows cannot rename a folder with open files
            if inner:
                # first of all, so that whoever opens the new data finds the new number
                raise_restore_epoch(root, journal["restores"] + 1)
                aside.mkdir(mode=0o700)  # the replaced data stays private (a umask could widen it)
                aside.chmod(0o700)
                for name in journal["live_items"]:
                    (root / name).rename(aside / name)
            else:
                root.rename(aside)
            _write_journal(jpath, {**journal, "phase": "aside"})
            _checkpoint("aside")
            if inner:
                for name in journal["new_items"]:
                    (new_dir / name).rename(root / name)
            else:
                new_dir.rename(root)
            swapped = True
            _sync_dir(root if inner else root.parent)
            _write_journal(jpath, {**journal, "phase": "live"})
            _checkpoint("live")
            _finish_swap(settings, aside, new_dir if inner else None, scratch=staged)
            _checkpoint("finished")
            jpath.unlink(missing_ok=True)
    except Exception as exc:
        if swapped and isinstance(exc, OSError):
            leftover = new_dir if inner else None
            _finish_after_failure(
                settings, jpath, aside, leftover, exc, staged=staged, kind=kind, notes=notes
            )
            return
        recover_interrupted_restore(settings, notify=False)  # put things back before reporting
        if isinstance(exc, DatabaseInUseError):
            raise BackupError(str(exc)) from exc
        if isinstance(exc, OSError):
            raise BackupError(
                f"the data folder could not be swapped ({exc}); your data was left as it was"
            ) from exc
        raise


def _stamp() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


@dataclass(frozen=True)
class RunningServer:
    """The `ppos serve` of a data folder, as the record it wrote says."""

    pid: int
    host: str
    port: int
    answers: bool  # its port does
    info: dict[str, Any]  # the whole record (version, layout of the data it knows, ...)


def ended(pid: int) -> bool:
    """Gone, or killed and not yet collected by its parent (only Linux can tell the second)."""
    if not process_alive(pid):
        return True
    with suppress(OSError, IndexError):
        stat = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8", errors="replace")
        return stat.rpartition(")")[2].split()[0] == "Z"
    return False


def _record(settings: Settings) -> tuple[dict[str, Any], bool]:
    """What the server of this data folder wrote, and whether it holds the lock now."""
    held = data_lock.holder(settings.local_data_dir)
    if held and held.get("what") == "serve" and "port" in held:
        return held, True
    path = settings.local_data_dir / "config" / "server.json"
    info = json.loads(path.read_text(encoding="utf-8"))  # an earlier version, or no locks here
    return info, False


def running_server(settings: Settings) -> RunningServer | None:
    """ANOTHER process serving this data folder. The lock says so for certain; else
    ``config/server.json`` does, and the number of a process that crashed may belong to something
    else by now: when it started says so, and where that cannot be told, its port has to answer."""
    try:
        info, held = _record(settings)
        pid, port, host = int(info["pid"]), int(info["port"]), str(info["host"])
        if ended(pid):
            return None
        # a data folder copied while the app ran carries a record of the other one
        if "data" in info and info["data"] != str(settings.local_data_dir.resolve()):
            return None
        tag = info.get("process")
        if not held and tag is not None and tag != process_tag(pid):
            return None
    except (OSError, ValueError, KeyError, TypeError, AttributeError, OverflowError):
        return None
    try:
        near = {"0.0.0.0": "127.0.0.1", "::": "::1"}.get(host, host)  # noqa: S104
        with socket.create_connection((near, port), timeout=2):
            answers = True
    except (OSError, ValueError, OverflowError):
        answers = False
    if not answers and not held and (tag is None or str(tag).endswith("-0")):
        return None
    return RunningServer(pid, host, port, answers, info)


def app_is_running(settings: Settings) -> bool:
    """Does another process hold this data folder, or a ``ppos serve`` without the lock answer?"""
    if data_lock.holder(settings.local_data_dir) is not None:
        return True
    running = running_server(settings)
    return running is not None and running.answers


def _at_work(journal: dict[str, Any]) -> str:
    """Of the process that wrote the journal of a swap: ``working``, ``gone``, or ``maybe`` (a
    process with its number runs, and nothing says whether it is the same one)."""
    pid = journal["pid"]
    if not process_alive(pid):
        return "gone"
    with suppress(OSError, IndexError):  # a killed one that nobody has collected yet
        stat = Path(f"/proc/{int(pid)}/stat").read_text(encoding="utf-8", errors="replace")
        if stat.rpartition(")")[2].split()[0] == "Z":
            return "gone"
    tag = journal.get("tag")
    if tag is None:
        return "maybe"
    if tag != process_tag(int(pid)):
        return "gone"
    return "maybe" if str(tag).endswith("-0") else "working"


def _journals(settings: Settings) -> Iterator[dict[str, Any]]:
    for path in (_outer_journal(settings), settings.local_data_dir / INNER_JOURNAL):
        with suppress(OSError, ValueError):
            journal = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(journal, dict):
                yield journal


def swap_state(settings: Settings) -> str | None:
    """For the running app: a swap that has not put the new data in place yet, and whether its
    process is still at it (``_at_work``). None: there is none."""
    for journal in _journals(settings):
        if journal.get("phase") != "live":
            with suppress(KeyError, ValueError, TypeError, OverflowError):
                return _at_work(journal)
    return None


def _restore_is_running(settings: Settings) -> bool:
    """In the middle of a swap the data folder, and ``server.json`` in it, are not in place: the
    journal says who is at work."""
    for journal in _journals(settings):
        with suppress(KeyError, ValueError, TypeError, OverflowError):
            if _at_work(journal) != "gone":
                return True
    return False


def recover_at_start(settings: Settings, *, command: bool = False) -> dict[str, Any] | None:
    """``recover_interrupted_restore``, unless the running app is at work in this data folder: its
    copy, backup or restore is not finished, but not interrupted either. ``command``: a short
    ``ppos`` command, which also leaves a restore alone that seems to be running."""
    if os.name == "posix" and (
        app_is_running(settings) or (command and _restore_is_running(settings))
    ):
        return None
    return recover_interrupted_restore(settings)


def recover_interrupted_restore(
    settings: Settings, *, notify: bool = True
) -> dict[str, Any] | None:
    """Finish or undo a restore that a crash cut short; remove scratch folders it left.

    Returns ``{"outcome": "unchanged" | "rolled_back" | "completed", ...}`` or None when there
    was nothing to do. With ``notify`` the result is kept for Settings and the banner.
    """
    root = settings.local_data_dir
    result: dict[str, Any] | None = None
    for jp in (_outer_journal(settings), root / INNER_JOURNAL):
        if not jp.exists():
            continue
        try:
            j = json.loads(jp.read_text(encoding="utf-8"))
            new, aside = Path(j["new"]), Path(j["aside"])
            staged = bool(j.get("new_is_staging", True))
            contents = j.get("mode") == "contents"
            if contents:
                live_items, new_items = list(j["live_items"]), list(j["new_items"])
        except (OSError, ValueError, KeyError, TypeError):
            jp.rename(jp.with_name(jp.name + ".unreadable"))
            continue
        if contents:
            one = _recover_contents(settings, j, new, aside, staged, live_items, new_items)
            if one["outcome"] != "completed" and isinstance(j.get("restores"), int):
                set_restore_epoch(root, j["restores"])  # last: only now it is the old data again
        else:
            one = _recover_folder(settings, j, new, aside, staged)
        one["kind"] = "put_back" if j.get("kind") == "put_back" else "restore"
        result = one or result
        jp.unlink(missing_ok=True)
    if result is None:
        result = _resolve_pending(settings)
    else:
        _pending_path(settings).unlink(missing_ok=True)
    for jp in (
        _outer_journal(settings),
        root / INNER_JOURNAL,
    ):  # a kill while a journal was written
        jp.with_name(jp.name + ".tmp").unlink(missing_ok=True)
    prefix = f"{_tmp_prefix(settings)}*"
    left = list(root.parent.glob(prefix)) if root.parent.is_dir() else []
    # only a restore's own scratch is never put in PPOS_STAGING_DIR. If the folder beside the data
    # is (or was) the shared one too, no other name says whose a folder there is
    certain = f"{_tmp_prefix(settings)}restore-new-"
    if any(not p.name.startswith(certain) for p in left) and scratch.used(settings, root.parent):
        left = [p for p in left if p.name.startswith(certain)]
    left += root.glob(f"{STAGING_PREFIX}*") if root.is_dir() else []
    at_work = scratch.clean(settings)
    for leftover in left:
        if name_in_use(leftover):  # another command unpacks or packs there now
            at_work = True
        elif leftover.is_dir():
            folders.discard(leftover)
    if not at_work:
        clean_partial_backups(settings, older_than_seconds=0)
    if result and notify:
        _write_notice(settings, result)
    return result


def _pending_path(settings: Settings) -> Path:
    return settings.local_data_dir / "cache" / "restore-pending.json"


def _resolve_pending(settings: Settings) -> dict[str, Any] | None:
    """A restore was killed while its safety backup was being checked: the restored data is
    live, and the old folder (if still there) is kept with the name of its safety backup."""
    path = _pending_path(settings)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        path.unlink(missing_ok=True)
        previous = Path(data["previous"]) if data.get("previous") else None
    except (OSError, ValueError, KeyError, TypeError):
        path.unlink(missing_ok=True)
        return None
    kept = previous if previous is not None and previous.is_dir() else None
    if kept is not None:
        _mark_previous(kept, str(data.get("safety_backup", "")))
    return {"outcome": "verify_interrupted", "kept": str(kept) if kept else None}


def _mark_from_journal(settings: Settings, kept: Path | None, j: dict[str, Any]) -> None:
    """A completed-after-crash swap: only the safety backup made for it, which the journal names,
    holds what moved aside. A command-line swap makes none."""
    name = j.get("safety")
    if kept is not None and name and any(b.name == name for b in list_backups(settings)):
        _mark_previous(kept, str(name))


def _recover_folder(
    settings: Settings, j: dict[str, Any], new: Path, aside: Path, staged: bool
) -> dict[str, Any]:
    root = settings.local_data_dir
    kept: Path | None = None
    if not aside.exists():  # nothing had moved yet: the data is as it was
        outcome = "unchanged"
        if staged:
            folders.discard(new)
    elif new.exists() or not root.exists():  # the new folder never went live: put back
        outcome = "rolled_back"
        if root.exists():  # something created an empty workspace meanwhile: keep it aside
            kept = root.with_name(f"{root.name}.pre-restore-stray-{_stamp()}")
            root.rename(kept)
        aside.rename(root)
        if staged:
            folders.discard(new)
    else:  # both renames happened: finish the job
        outcome = "completed"
        _finish_swap(settings, aside)
        kept = aside if aside.exists() else None
        _mark_from_journal(settings, kept, j)
    return {"outcome": outcome, "kept": str(kept) if kept else None}


def _recover_contents(
    settings: Settings,
    j: dict[str, Any],
    new: Path,
    aside: Path,
    staged: bool,
    live_items: list[str],
    new_items: list[str],
) -> dict[str, Any]:
    """The same three outcomes for a swap of the folder's contents (see ``_swap_in``)."""
    root = settings.local_data_dir
    moved = [n for n in live_items if os.path.lexists(aside / n)]
    kept: Path | None = None
    # every new item is in place (the kill, or a full disk, came before that was written down)
    all_in = j.get("phase") == "aside" and all(
        os.path.lexists(root / n) and not os.path.lexists(new / n) for n in new_items
    )
    if j.get("phase") == "live" or (all_in and new_items):  # finish the job
        outcome = "completed"
        _finish_swap(settings, aside, new, scratch=staged)
        kept = aside if aside.exists() else None
        _mark_from_journal(settings, kept, j)
    elif not moved:  # nothing had moved yet: the data is as it was
        outcome = "unchanged"
        if aside.is_dir() and not any(aside.iterdir()):
            aside.rmdir()
        if staged:
            folders.discard(new)
    else:  # put every item back where it was
        outcome = "rolled_back"
        for name in new_items:  # new items that already moved in go back to their folder
            if os.path.lexists(root / name) and not os.path.lexists(new / name):
                (root / name).rename(new / name)
        stray: Path | None = None
        for name in moved:
            if os.path.lexists(root / name):  # created meanwhile: keep it, never overwrite
                stray = stray or root / f"{PREVIOUS_PREFIX}stray-{_stamp()}"
                stray.mkdir(exist_ok=True)
                (root / name).rename(stray / name)
            (aside / name).rename(root / name)
        kept = stray
        if aside.is_dir() and not any(aside.iterdir()):
            aside.rmdir()
        if staged:
            folders.discard(new)
    return {"outcome": outcome, "kept": str(kept) if kept else None}


_NOTICE_TEXT = {
    "unchanged": "A restore was interrupted before it changed anything — your data is as it was.",
    "rolled_back": "A restore was interrupted — your previous data was put back.",
    "completed": "A restore was interrupted — it was completed; your restored data is in place.",
    "verify_interrupted": (
        "A restore was interrupted while its safety backup was being checked — your restored data "
        "is in place. The data you had before is kept, if it is still there (Settings: Put back)."
    ),
}  # fmt: skip
_PUT_BACK_NOTICE_TEXT = {
    "unchanged": "A put back was interrupted before it changed anything — your data is as it was.",
    "rolled_back": "A put back was interrupted — your data from before it is back in place.",
    "completed": "A put back was interrupted — it was completed; the data you put back is in place.",  # noqa: E501
}  # fmt: skip


def _write_notice(settings: Settings, result: dict[str, Any]) -> None:
    try:
        path = ensure_data_dir(settings) / "cache" / NOTICE_FILE
        path.write_text(
            json.dumps(
                {
                    "outcome": result["outcome"],
                    "message": (
                        _PUT_BACK_NOTICE_TEXT.get(
                            result["outcome"], _NOTICE_TEXT[result["outcome"]]
                        )
                        if result.get("kind") == "put_back"
                        else _NOTICE_TEXT[result["outcome"]]
                    ),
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
    before_swap: Callable[[], str | None] | None = None,
    notes: list[str] | None = None,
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
        _drop_foreign(stage)
        scratch.remember(settings)  # the list comes along into the restored data
        _keep_live_secrets(root, stage)
        # since when files were unused says nothing about other data: it starts again (B-093)
        (stage / UNUSED_RECORD).unlink(missing_ok=True)
        if settings.db_path.exists() and not force:
            raise BackupError(
                f"{root} already contains a database; re-run with --force to replace it "
                "(current data will be moved aside, not deleted)"
            )
        safety = before_swap() if before_swap is not None else None
    except Exception:
        shutil.rmtree(stage, ignore_errors=True)
        raise

    if not settings.db_path.exists():  # nothing to lose: fill the (new or empty) folder
        root.mkdir(parents=True, exist_ok=True)
        (root / UNUSED_RECORD).unlink(missing_ok=True)
        log = root / "db" / "ppos.sqlite3-wal"
        if log.is_file() and log.stat().st_size:  # left without its database: not ours to remove
            log.rename(_free_name(log.with_name(f"{log.name}.left-over-{_stamp()}")))
        for stale in (log, log.with_name("ppos.sqlite3-shm")):
            stale.unlink(missing_ok=True)
        with live_vault_kept(root, stage):
            pass  # a vault without a database: it stays as well (the copy below brings the same)
        for item in stage.iterdir():
            dest = root / item.name
            if dest.exists():
                if dest.is_dir():
                    shutil.copytree(item, dest, dirs_exist_ok=True, copy_function=_copy_changed)
                else:
                    shutil.copy2(item, dest)
            else:
                item.rename(dest)
        shutil.rmtree(stage, ignore_errors=True)
        ensure_data_dir(settings)
        return None

    aside = _free_name(_previous_path(settings, stage.parent == root))
    _swap_in(settings, stage, aside, staged=True, safety=safety, notes=notes)
    return aside


def _copy_changed(src: str, dst: str) -> None:
    """A file that is there already with the same content is not rewritten (a crash in the middle
    would damage it)."""
    if not (Path(dst).is_file() and filecmp.cmp(src, dst, shallow=False)):
        shutil.copy2(src, dst)


def _previous_path(settings: Settings, inner: bool) -> Path:
    """Where the replaced data is kept: beside the data folder, or inside it (``inner``)."""
    root = settings.local_data_dir
    if inner:
        return root / f"{PREVIOUS_PREFIX}{_stamp()}"
    return root.with_name(f"{root.name}.pre-restore-{_stamp()}")


def foreign_in_manifest(manifest: dict[str, Any]) -> list[str]:
    """Top-level names an archive carries that are not this app's (an older version swept up trash
    folders and ``lost+found`` from a volume root). A restore leaves them out."""
    names = {str(rel).split("/", 1)[0] for rel in manifest.get("files", {})}
    return sorted(
        n for n in names if n not in OWN_TOP_LEVEL and n != "backups" and not _internal_name(n)
    )


def _drop_foreign(stage: Path) -> None:
    """Only the app's own items come out of an archive: a foreign entry on this volume is not ours
    to replace or to move, and the live ``restore-epoch`` is this install's, not the backup's."""
    for item in list(stage.iterdir()):
        if item.name not in OWN_TOP_LEVEL and item.name != "backups":
            if item.is_dir() and not item.is_symlink():
                shutil.rmtree(item, ignore_errors=True)
            else:
                item.unlink(missing_ok=True)


def _keep_live_secrets(root: Path, stage: Path, names: tuple[str, ...] = LIVE_SECRETS) -> None:
    """The restored folder keeps THIS install's token and paired browsers, never those of the backup
    (older backups carried them): a revoked browser stays revoked, and the token does not change."""
    for rel in names:
        if rel == data_lock.LOCK_FILE:
            data_lock.carry(root, stage)  # the same file, not a copy
            continue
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
    notes: list[str] = []

    def take_safety_backup() -> str:  # after the archive proved sound, before anything changes
        try:
            made = create_backup(settings, label="before-restore", damaged="keep")  # the way back
        except DatabaseNotOpenError as exc:
            raise BackupError(
                f"{exc} The current data could not be backed up first, so nothing was changed. "
                "Or close the app and restore in a terminal, which moves the current data aside: "
                f'ppos --data-dir "{settings.local_data_dir}" restore <file> --force'
            ) from exc
        safety.append(made)
        return made.path.name

    try:
        aside = restore_backup(
            settings,
            archive,
            force=True,
            passphrase=passphrase,
            before_swap=take_safety_backup,
            notes=notes,
        )
    except OSError as exc:
        if exc.errno in (errno.ENOSPC, errno.EACCES, errno.EPERM, errno.EROFS):
            raise BackupError(explain_os_error(exc, "the restored data")) from exc
        raise BackupError("that file is not a usable Personal OS backup") from exc
    except (tarfile.TarError, EOFError, KeyError, ValueError) as exc:
        raise BackupError("that file is not a usable Personal OS backup") from exc
    result = _after_swap(settings, manifest.get("created_at"), safety[0], aside, notes)
    left_out = foreign_in_manifest(manifest)
    if left_out:
        shown = ", ".join(left_out[:6]) + (" …" if len(left_out) > 6 else "")
        result["skipped"] = left_out
        notes.append(
            f"The backup also held {len(left_out)} item(s) that are not Personal OS data "
            f"({shown}); "
            "they were left out and your own copies of them were not touched."
        )
    if notes:
        result["note"] = " ".join(notes)
    return result


def _after_swap(
    settings: Settings,
    restored_from: Any,
    made: BackupInfo,
    aside: Path | None,
    notes: list[str],
) -> dict[str, Any]:
    """``notes``: what went wrong on the way. With any, the folder moved aside is kept (it may
    hold more than the safety backup: a damaged log)."""
    from ppos.infrastructure.migrations import discover, upgrade

    safety = made.path
    # On record while the safety backup is checked: a kill in here is noticed at the next start
    # (the journal is already gone, so nothing else would say that the restore did not finish).
    pending = _pending_path(settings)
    with suppress(OSError):
        pending.write_text(
            json.dumps({"previous": str(aside) if aside else None, "safety_backup": safety.name}),
            encoding="utf-8",
        )
    try:
        conn = connect(settings.db_path)
        try:
            upgrade(conn, discover(settings.migrations_dir))
        finally:
            conn.close()
    except (sqlite3.Error, OSError):
        if not any(n.startswith(_SWAPPED) for n in notes):
            raise
        notes.append("The data could not be opened yet: restart Personal OS after that.")
    # The moved-aside folder is a full plaintext copy of the old data. Once the safety backup
    # is proven readable it holds the same thing, so the copy goes; if that cannot be shown it
    # is kept and reported (Settings lists it with Put back / Delete, `ppos uninstall` names it).
    kept = aside
    # A database that could not be read is kept too: the bare file lacks its newest changes.
    # (that files of the owner stay behind is no reason not to look at the rest too)
    others = [n for n in notes if not n.startswith(_STAYS)]
    proven = aside is not None and not (others or made.raw_database)
    names: list[str] = []  # why it is kept, for Settings to say later
    files = _safety_is_good(safety, settings) if aside is not None and proven else None
    if aside is not None and files:
        root = settings.local_data_dir
        try:
            left = only_in(aside, root, files, move=True)
        except OSError:
            left = ["."]
        if not left:
            try:
                folders.remove_tree(aside)
            except folders.MountedError:
                notes.append(f"{_STAYS} {aside}: a disk or folder is mounted in it.")
            except OSError:
                pass  # what stays is listed in Settings
            kept = aside if aside.exists() else None
        else:
            names = left
            notes[:] = others  # one sentence, with all the names
            _say_kept(aside, left, notes)
    if kept is not None:
        if not names:
            with suppress(OSError):
                names = only_in(kept, settings.local_data_dir)
        _mark_previous(kept, safety.name, names)
    pending.unlink(missing_ok=True)
    return {
        "restored_from": restored_from,
        "safety_backup": safety.name,
        "previous_data": str(kept) if kept else None,
    }


def _safety_is_good(archive: Path, settings: Settings | None = None) -> dict[str, str] | None:
    """The list of files of the (unencrypted) safety backup, when every one matches its checksum."""
    try:
        with tarfile.open(archive, "r:gz") as tar, _scratch(settings) as tmp_name:
            tmp = Path(tmp_name)
            members = _safe_members(tar)
            if hasattr(tarfile, "data_filter"):
                tar.extractall(tmp, members=members, filter="data")
            else:
                tar.extractall(tmp, members=members)  # noqa: S202 - members validated above
            manifest = json.loads((tmp / MANIFEST).read_text(encoding="utf-8"))
            files: dict[str, str] = manifest["files"]
            good = all(
                (tmp / rel).is_file() and _sha256(tmp / rel) == want for rel, want in files.items()
            )
            return files if good else None
    # PposError: no room for temporary files. The data is swapped by then, so this is no failure
    # of the restore: nothing is proven, and the folder moved aside stays.
    except (tarfile.TarError, EOFError, OSError, KeyError, ValueError, PposError):
        return None


@contextmanager
def _scratch(settings: Settings | None) -> Iterator[str]:
    if settings is None:
        with tempfile.TemporaryDirectory() as tmp:
            yield tmp
    else:
        with staging(settings, "verify") as tmp_path:
            yield str(tmp_path)


def previous_copies(settings: Settings) -> list[tuple[Path, int]]:
    """Folders of replaced data kept beside (``<data_dir>.pre-restore-*``) or inside
    (``.pre-restore-*``) the data folder, with their size."""
    root = settings.local_data_dir
    found = list(root.parent.glob(f"{root.name}.pre-restore-*"))
    if root.is_dir():
        found += root.glob(f"{PREVIOUS_PREFIX}*")
    out = []
    for p in sorted(found):
        if p.is_dir() and (not p.is_symlink() or _linked_copy(root, p)):
            size = sum(f.stat().st_size for f in p.rglob("*") if f.is_file())
            out.append((p, size))
    return out


def _linked_copy(root: Path, path: Path) -> bool:
    """A link this app renamed aside: the data folder had become one while the app ran. (At a start
    the link is followed, and the folder it leads to is the data folder.)"""
    stamp = path.name.removeprefix(f"{root.name}.pre-restore-")
    return (
        _OWN_STAMP.fullmatch(stamp) is not None
        and (path / DB_REL).is_file()
        and path.resolve() != root.resolve()
    )


def delete_previous_copy(settings: Settings, name: str) -> None:
    for p, _ in previous_copies(settings):
        if p.name == name:
            if p.is_symlink():  # nothing is ever deleted through a link
                raise BackupError(
                    f"That copy is a link to {p.resolve()}, so it is not deleted from here. Delete "
                    "what is there yourself, when you have what you need from it."
                )
            try:
                folders.remove_tree(p)
            except folders.MountedError as exc:
                raise BackupError(
                    "A disk or folder is mounted inside that folder, so deleting it would delete "
                    "what is on the disk. Unmount it first. Nothing was deleted."
                ) from exc
            return
    raise BackupError("no such previous-data folder")


def _mark_previous(folder: Path, safety_name: str, kept_for: list[str] | None = None) -> None:
    """Remember which safety backup was made of the data in ``folder``, and the files because of
    which it was kept (best effort)."""
    with suppress(OSError):
        (folder / PREVIOUS_MARKER).write_text(
            json.dumps({"safety_backup": safety_name, "kept_for": (kept_for or [])[:50]}),
            encoding="utf-8",
        )


def only_there(folder: Path, root: Path) -> list[str]:
    """For Settings and the question before deleting: the files noted when the folder was kept
    (those still there), and what a backup never carries."""
    noted: list[str] = []
    with suppress(OSError, ValueError, KeyError, TypeError, RecursionError):  # a damaged marker
        data = json.loads((folder / PREVIOUS_MARKER).read_text(encoding="utf-8"))
        noted = [n for n in data["kept_for"] if isinstance(n, str) and os.path.lexists(folder / n)]
    return list(dict.fromkeys([*noted, *only_in(folder, root)]))


def checked_backup_for(settings: Settings, name: str) -> str | None:
    """The name of a backup that holds the data in a previous-data folder AND passes its
    checksums right now; None when there is none (then deleting the folder loses that data).

    The folder remembers its safety backup (made just before the data was replaced); the file
    is read and every checksum compared, so "checked" is true at the moment you are asked.
    """
    match = next((p for p, _ in previous_copies(settings) if p.name == name), None)
    if match is None:
        raise BackupError("no such previous-data folder")
    try:
        want = json.loads((match / PREVIOUS_MARKER).read_text(encoding="utf-8"))["safety_backup"]
        path = backup_path(settings, str(want))
    except (OSError, ValueError, KeyError, TypeError, RecursionError, BackupError):
        return None
    if is_encrypted(path) or not _safety_is_good(path, settings):
        return None
    return path.name


def _refuse_damaged(db: Path) -> None:
    try:
        with closing(sqlite3.connect(db)) as conn:
            current_version(conn)
    except sqlite3.OperationalError:
        pass  # busy, no space: says nothing about the database
    except sqlite3.DatabaseError as exc:
        raise BackupError(
            "The database in that folder is damaged, so it cannot be put back. Your data and the "
            "folder were left as they were."
        ) from exc


_OWN_STAMP = re.compile(r"(\d{8}T\d{6}Z)(?:-(\d+))?")


def set_aside_folders(settings: Settings) -> tuple[list[Path], list[Path]]:
    """The set-aside folders that hold a database, newest first: those with a name this app gave
    them, and those the person named (or renamed)."""
    root = settings.local_data_dir
    found = list(root.parent.glob(f"{root.name}.pre-restore-*"))
    found += root.glob(f"{PREVIOUS_PREFIX}*") if root.is_dir() else []
    ours: list[tuple[tuple[str, int], Path]] = []
    theirs: list[Path] = []
    for path in found:
        if path.is_symlink() or not (path / DB_REL).is_file():
            continue
        inside = path.parent == root
        prefix = PREVIOUS_PREFIX if inside else f"{root.name}.pre-restore-"
        stamp = _OWN_STAMP.fullmatch(path.name.removeprefix(prefix))
        if stamp:
            ours.append(((stamp[1], int(stamp[2] or 0)), path))
        else:
            theirs.append(path)
    theirs.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    return [p for _, p in sorted(ours, reverse=True)], theirs


def undo_restore(settings: Settings, folder: Path, notes: list[str]) -> Path | None:
    """Make a set-aside folder the data again, by renames only: nothing is copied or deleted, and
    what is there now is set aside in its turn (returned). The app must not be running."""
    root = settings.local_data_dir
    inner = swaps_contents(settings) or folder.parent == root
    if inner and folder.parent != root:
        raise BackupError(
            f"{folder} cannot be renamed into {root}. Start Personal OS and use Put back in "
            "Settings. Nothing was changed."
        )
    set_log, live_log = _keep_log(folder / DB_REL), _keep_log(settings.db_path)
    fold_log(folder / DB_REL)
    _refuse_damaged(folder / DB_REL)
    (folder / PREVIOUS_MARKER).unlink(missing_ok=True)  # notes of the app about the folder,
    (folder / UNUSED_RECORD).unlink(missing_ok=True)  # which would be wrong once it is in use
    aside: Path | None = None
    if not root.exists():
        folder.rename(root)
    else:
        for rel in LIVE_SECRETS:  # as after a restore: a browser signed out stays signed out
            live = root / rel
            if rel == data_lock.LOCK_FILE:
                data_lock.carry(root, folder)
            elif live.is_file() and not live.is_symlink():
                (folder / rel).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(live, folder / rel)
        aside = _free_name(_previous_path(settings, inner))
        _swap_in(settings, folder, aside, staged=False, kind="put_back", notes=notes)
    if set_log:
        notes.append(_damaged_note("you brought back", root / "db" / set_log))
    if live_log and aside is not None:
        notes.append(_damaged_note("you had until now", aside / "db" / live_log))
    if aside is not None:
        _say_kept(aside, only_in(aside, root), notes)
    return aside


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
    # both before anything opens these databases: opening may empty a damaged log
    put_back_log, live_log = _keep_log(match / DB_REL), _keep_log(settings.db_path)
    fold_log(match / DB_REL)
    _refuse_damaged(match / DB_REL)
    safety = create_backup(settings, label="before-put-back", damaged="keep")
    notes: list[str] = []
    swap: dict[str, Any] = {"kind": "put_back", "safety": safety.path.name, "notes": notes}
    root = settings.local_data_dir
    (match / PREVIOUS_MARKER).unlink(missing_ok=True)  # it is about to become live data
    (match / UNUSED_RECORD).unlink(missing_ok=True)  # as after a restore
    _keep_live_secrets(root, match)  # a browser removed since stays removed, as after a restore
    inner = swaps_contents(settings) or match.parent == root
    aside = _free_name(_previous_path(settings, inner))
    if inner and match.parent != root:
        # a folder beside a mount point cannot be renamed into it: copy it in, then drop it
        copy = stage_dir(settings, "put-back")
        try:
            shutil.copytree(match, copy, dirs_exist_ok=True, symlinks=True)
            _swap_in(settings, copy, aside, staged=True, **swap)
        except BaseException:
            folders.discard(copy)
            raise
        # it goes only when all of it arrived (its vault: live_vault_kept joined it, loses none)
        arrived = only_in(match, root, {DB_REL: ""})
        if not [n for n in arrived if n.split("/")[0] != VAULT_DIR]:
            folders.discard(match)
    else:
        _swap_in(settings, match, aside, staged=False, **swap)
    if put_back_log:
        notes.append(_damaged_note("you put back", root / "db" / put_back_log))
    if live_log:
        notes.append(_damaged_note("you had until now", aside / "db" / live_log))
    _say_kept(aside, only_in(aside, root), notes)
    result = _after_swap(settings, None, safety, aside, notes)
    if notes:
        result["note"] = " ".join(notes)
    return result


# Derived data, rebuilt from the rest: never exported (and binary vectors aren't JSON).
EXPORT_EXCLUDED_PREFIXES = ("sqlite_", "search_index")
EXPORT_EXCLUDED = {
    "embeddings": "search-by-meaning vectors; rebuilt by Assistant → update index",
    "note_points": "the checklist lines of notes; rebuilt from the notes",
    "upgrade_steps": "bookkeeping",
    "picture_text": "words read from pictures; read again",
}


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


def _base64(value: object) -> dict[str, str]:
    """Bytes, which JSON does not have: the lock's keys, themselves encrypted with the password."""
    if not isinstance(value, bytes):
        raise TypeError(f"cannot export {type(value).__name__}")
    return {"base64": base64.b64encode(value).decode("ascii")}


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
    text = json.dumps(payload, indent=2, ensure_ascii=False, default=_base64)
    dest.write_text(text, encoding="utf-8")
    dest.chmod(0o600)
    return dest
