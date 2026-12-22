"""The vault file on disk: atomic writes, every previous version kept (docs/specs/vault.md, 3).

Knows nothing about entries. A save writes the new state to ``versions/`` first and then replaces
``vault.age``, so a crash leaves a complete old or a complete new file, and whatever is put in
place of ``vault.age`` from outside, the last state is still there.
"""

from __future__ import annotations

import contextlib
import errno
import hashlib
import os
import re
import secrets
import stat
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from ppos.application.ports import VaultFile, VaultVersion
from ppos.domain.secrets_vault import VaultFileError, VaultNotFoundError
from ppos.infrastructure.age_cipher import work_factor
from ppos.shared.errors import ConflictError

FOLDER = "vault"
NAME = "vault.age"
RECOVERY = "vault_recovery.json"  # sorts after vault.age: a backup copies it second
VERSIONS = "versions"
LOCK = ".lock"
LOCK_WAIT = 30.0  # seconds: another copy of the app may be saving
MAX_FILE = 64 * 1024 * 1024
_VERSION = re.compile(r"vault-(\d{6,})-(\d{8}T\d{12}Z)-([0-9a-f]{64})(\.outside)?\.age")
_ASIDE = re.compile(r"way-back-(\d{6,})-\d{8}T\d{12}Z\.json")  # old recovery files, never read
_TMP = re.compile(r"\.tmp-[0-9a-f]{16}")


def _checkpoint(step: str) -> None:
    """A boundary between two steps of a save. Tests raise here to simulate a crash."""


def _sync_dir(path: Path) -> None:
    if os.name != "posix":
        return
    with contextlib.suppress(OSError):
        fd = os.open(path, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def _digest(blob: bytes) -> str:
    return hashlib.sha256(blob).hexdigest()


def _explain(exc: OSError) -> str:
    if exc.errno in (errno.ENOSPC, getattr(errno, "EDQUOT", -1)):
        return "there is not enough free disk space: the vault was not changed"
    if exc.errno in (errno.EACCES, errno.EPERM, errno.EROFS):
        return "the app may not write to the vault folder: the vault was not changed"
    return f"the vault could not be written ({exc.strerror}): it was not changed"


class VaultStore:
    """Implements ``ports.VaultFileStore``."""

    def __init__(self, data_dir: Path) -> None:
        self._dir = data_dir / FOLDER
        self._path = self._dir / NAME
        self._versions = self._dir / VERSIONS
        self._mutex = threading.RLock()
        self._held = False

    @property
    def path(self) -> str:
        """For the recovery sheet: where the file is."""
        return str(self._path)

    # ---------------------------------------------------------------- reading
    def read(self) -> VaultFile | None:
        self._check_folders()
        blob = self._read(self._path)
        return None if blob is None else VaultFile(blob, _digest(blob))

    def _check_folders(self) -> None:
        """A link would put the vault where backups do not look and where others may read it."""
        for folder in (self._dir, self._versions):
            try:
                info = folder.lstat()
            except OSError:
                continue  # missing: made by the first save
            if not stat.S_ISDIR(info.st_mode):
                raise VaultFileError(
                    f"“{folder.name}” in the vault is a link or not a folder: put the real folder "
                    "there (nothing was read or written)"
                )
            if os.name == "posix" and info.st_mode & 0o077:
                with contextlib.suppress(OSError):
                    folder.chmod(0o700)

    def _read(self, path: Path) -> bytes | None:
        problem = ""
        try:
            fd = os.open(
                path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0)
            )
            with os.fdopen(fd, "rb") as fh:
                info = os.fstat(fh.fileno())
                if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_FILE:
                    problem = "the vault file is not a normal file of a normal size"
                else:
                    if os.name == "posix" and info.st_mode & 0o077:  # copied in with loose rights
                        with contextlib.suppress(OSError):
                            path.chmod(0o600)
                    return fh.read()
        except FileNotFoundError:
            return None
        except OSError as exc:
            problem = (
                "the vault file is a link: put the file itself in the vault folder"
                if exc.errno == errno.ELOOP
                else f"the vault file could not be read ({exc.strerror})"
            )
        raise VaultFileError(problem)

    def _try_read(self, path: Path) -> bytes | None:
        """For versions: one that cannot be read must not stop the others or a save."""
        with contextlib.suppress(VaultFileError):
            return self._read(path)
        return None

    def versions(self) -> list[VaultVersion]:
        """Newest first (by number: the clock may have been wrong). ``intact``: the content still
        has the checksum in the name. ``saved_here`` False: found in place of our file, or brought
        by a backup."""
        current = self.read()
        out = []
        for path in self._version_files():
            number, stamp, digest, outside = _VERSION.fullmatch(path.name).groups()  # type: ignore[union-attr]
            blob = self._try_read(path)
            out.append(
                VaultVersion(
                    name=path.name,
                    saved_at=datetime.strptime(stamp, "%Y%m%dT%H%M%S%fZ").replace(
                        tzinfo=timezone.utc
                    ),
                    number=int(number),
                    size=len(blob or b""),
                    readable=blob is not None,
                    intact=blob is not None and _digest(blob) == digest,
                    saved_here=not outside,
                    current=current is not None and blob == current.blob,
                )
            )
        return sorted(out, key=lambda v: (v.number, v.name), reverse=True)

    def has_versions(self) -> bool:
        self._check_folders()
        return bool(self._version_files())

    def _version_files(self) -> list[Path]:
        if not self._versions.is_dir():
            return []
        return [p for p in self._versions.iterdir() if _VERSION.fullmatch(p.name)]

    def knows(self, digest: str) -> bool:
        """Did this app write exactly this state (so: not damaged, not put there from outside)?"""
        return any(p.name.endswith(f"-{digest}.age") for p in self._version_files())

    # ---------------------------------------------------------------- writing
    @contextmanager
    def exclusive(self) -> Iterator[None]:
        """Only one writer, also between two running copies of the app."""
        with self._mutex:
            if self._held:
                yield
                return
            self._check_folders()
            problem = ""
            try:
                for folder in (self._dir, self._versions):
                    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
                self._check_folders()
                fd = os.open(
                    self._dir / LOCK, os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0), 0o600
                )
            except OSError as exc:
                problem = _explain(exc)
            if problem:
                raise VaultFileError(problem)
            try:
                _flock(fd)
                self._held = True
                yield
            finally:
                self._held = False
                os.close(fd)  # also gives the lock back

    def write(self, blob: bytes, expected: str | None) -> str:
        """Replace the file if it is still the one with the checksum ``expected`` (None: there is
        no file). Returns the new checksum."""
        return self._write(blob, expected, outside=False)

    def _write(self, blob: bytes, expected: str | None, *, outside: bool) -> str:
        if work_factor(blob) is None:  # never put anything unencrypted on the disk
            raise VaultFileError("refused to save: the data is not encrypted")
        with self.exclusive():
            current = self.read()
            if (current.digest if current else None) != expected:
                raise ConflictError("the vault file was changed by another program")
            problem = ""
            try:
                self._drop_leftovers()
                if current is not None:
                    self._keep(current.blob, outside=not self.knows(current.digest))
                self._keep(blob, outside=outside)
                _checkpoint("version kept")
                self._replace(self._path, blob)
            except OSError as exc:
                problem = _explain(exc)
            if problem:
                raise VaultFileError(problem)
            return _digest(blob)

    def read_version(self, name: str) -> VaultFile:
        if not _VERSION.fullmatch(name):
            raise VaultNotFoundError("version")
        self._check_folders()
        blob = self._read(self._versions / name)
        if blob is None:
            raise VaultNotFoundError("version")
        digest = _digest(blob)
        if f"-{digest}." not in name:
            raise VaultFileError("this version is damaged: choose another one")
        return VaultFile(blob, digest)

    def restore(self, name: str) -> None:
        """Make a previous version the current file. What it replaces is kept as well."""
        with self.exclusive():
            version, current = self.read_version(name), self.read()
            outside = name.endswith(".outside.age")
            self._write(version.blob, current.digest if current else None, outside=outside)

    def keep_outside(self, blob: bytes) -> None:
        """Something that came from another place: among the versions first, before it is used."""
        if work_factor(blob) is None:
            raise VaultFileError("refused to keep: the data is not encrypted")
        with self.exclusive():
            problem = ""
            try:
                self._keep(blob, outside=True)
            except OSError as exc:
                problem = _explain(exc)
            if problem:
                raise VaultFileError(problem)

    def adopt(self, blob: bytes, expected: str | None) -> str:
        """Make a file from another place the current one. The caller opened it and found that it
        is ours, so from now on it counts as written here."""
        end = f"-{_digest(blob)}.outside.age"
        with self.exclusive():
            for path in self._version_files():
                if path.name.endswith(end) and self._try_read(path) == blob:
                    with contextlib.suppress(OSError):
                        path.replace(
                            path.with_name(path.name.removesuffix(".outside.age") + ".age")
                        )
            return self._write(blob, expected, outside=False)

    # ------------------------------------------- the way back in (docs/specs/vault.md, 14)
    def has_recovery(self) -> bool:
        return (self._dir / RECOVERY).is_file()

    def read_recovery(self) -> bytes | None:
        self._check_folders()
        return self._read(self._dir / RECOVERY)

    def write_recovery(self, blob: bytes) -> None:
        problem = ""
        with self.exclusive():
            try:
                self._replace(self._dir / RECOVERY, blob)
            except OSError as exc:
                problem = _explain(exc)
        if problem:
            raise VaultFileError(problem)

    def remove_recovery(self) -> None:
        problem = ""
        with self.exclusive():
            try:
                (self._dir / RECOVERY).unlink(missing_ok=True)
                _checkpoint("recovery removed")
                _sync_dir(self._dir)
            except OSError as exc:
                problem = _explain(exc)
        if problem:
            raise VaultFileError(problem)

    def set_recovery_aside(self) -> str | None:
        """Another computer turned it off: keep the file next to the versions, under a name that is
        never read as a way back in and never used twice. Returns the name (None: no file)."""
        problem = ""
        with self.exclusive():
            path = self._dir / RECOVERY
            if self.read_recovery() is None:
                return None
            try:
                now = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
                numbers = [int(p.name.split("-")[2]) for p in self._aside_files()]
                name = f"way-back-{max(numbers, default=0) + 1:06d}-{now}.json"  # locked: no race
                path.chmod(0o600)
                path.rename(self._versions / name)
                _checkpoint("recovery set aside")
                _sync_dir(self._versions)
                _sync_dir(self._dir)
                return name
            except OSError as exc:
                problem = _explain(exc)
        raise VaultFileError(problem)

    def take_recovery_back(self, name: str) -> None:
        """What it was set aside for did not happen."""
        problem = ""
        with self.exclusive():
            path = self._versions / name
            if not _ASIDE.fullmatch(name) or self.has_recovery() or not path.is_file():
                return
            try:
                path.rename(self._dir / RECOVERY)
                _sync_dir(self._dir)
                _sync_dir(self._versions)
            except OSError as exc:
                problem = _explain(exc)
        if problem:
            raise VaultFileError(problem)

    def _aside_files(self) -> list[Path]:
        if not self._versions.is_dir():
            return []
        return [p for p in self._versions.iterdir() if _ASIDE.fullmatch(p.name)]

    def _carry_recovery(self, other: VaultStore, *, live: bool) -> None:
        """It belongs to the vault that stays: also when that one has none (it was turned off).
        Set aside (not ``live``) and without one: the backup's may open the backup's vault."""
        blob = self._try_read(self._dir / RECOVERY)
        if blob is not None:
            other._replace(other._dir / RECOVERY, blob)
        elif live and not self.has_recovery():
            (other._dir / RECOVERY).unlink(missing_ok=True)

    def set_aside(self) -> str:
        """Move the current file into the versions, for somebody who knows only an older passphrase.
        Returns the name of the version that has its content."""
        with self.exclusive():
            current = self.read()
            if current is None:
                raise VaultFileError("there is no vault file to set aside")
            self._keep(current.blob, outside=not self.knows(current.digest))
            for path in self._version_files():
                if self._try_read(path) == current.blob:
                    _checkpoint("set aside")
                    self._path.unlink()
                    _sync_dir(self._dir)
                    return path.name
            raise VaultFileError("the vault file could not be kept: it stays where it is")

    def _keep(self, blob: bytes, *, outside: bool) -> None:
        digest = _digest(blob)
        same = [p for p in self._version_files() if f"-{digest}." in p.name]
        if any(self._try_read(p) == blob for p in same):  # compared: a damaged copy does not count
            return
        now = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        numbers = [int(p.name.split("-")[1]) for p in self._version_files()]
        name = f"vault-{max(numbers, default=0) + 1:06d}-{now}-{digest}"
        self._replace(self._versions / f"{name}{'.outside' if outside else ''}.age", blob)

    # ------------------------------------------------------------ restore of a backup
    def carry_into(self, other: VaultStore) -> None:
        """Before ``other`` (the vault folder of a backup) takes the place of this one: this vault
        stays the current one, the other's file and versions join the versions. Nothing of either is
        lost, whenever this is interrupted. Previous versions without a current file (set aside)
        stay that way: the owner chooses. A version that cannot be read is left out here; it is
        still in the folder this restore moves aside."""
        mine = self.read()
        if mine is None and not self.has_versions():
            return
        with other.exclusive():
            theirs = other._try_read(other._path)
            if theirs is not None and (mine is None or theirs != mine.blob):
                other._keep(theirs, outside=not other.knows(_digest(theirs)))
            have = {p.name for p in other._version_files()}
            for path in self._version_files():
                blob = self._try_read(path)
                if blob is not None and path.name not in have:
                    other._replace(other._versions / path.name, blob)
            for path in self._aside_files():
                blob = self._try_read(path)
                if blob is not None and not (other._versions / path.name).exists():
                    other._replace(other._versions / path.name, blob)
            self._carry_recovery(other, live=mine is not None)
            if mine is not None:
                other._replace(other._path, mine.blob)
            else:
                other._path.unlink(missing_ok=True)  # its content is among the versions now
                _sync_dir(other._dir)

    def _replace(self, path: Path, blob: bytes) -> None:
        """Temporary file, fsync, read back, rename, fsync of the folder."""
        tmp = path.with_name(f".tmp-{secrets.token_hex(8)}")
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0)
        try:
            fd = os.open(tmp, flags, 0o600)
            with os.fdopen(fd, "wb") as fh:
                fh.write(blob)
                fh.flush()
                os.fsync(fh.fileno())
            if tmp.read_bytes() != blob:
                raise OSError(errno.EIO, "the disk did not store the file correctly")
            _checkpoint(f"written {path.name}")
            tmp.replace(path)
        except Exception:  # not BaseException: a test's "crash" leaves the file, as a real one does
            tmp.unlink(missing_ok=True)
            raise
        _sync_dir(path.parent)

    def _drop_leftovers(self) -> None:
        """Temporary files of a crash (encrypted, and never reported as saved)."""
        for folder in (self._dir, self._versions):
            for path in folder.iterdir():
                if _TMP.fullmatch(path.name):
                    path.unlink(missing_ok=True)


def _flock(fd: int) -> None:
    try:
        import fcntl
    except ImportError:  # not Linux or macOS: one running copy only, guarded by the mutex
        return
    until = time.monotonic() + LOCK_WAIT
    while True:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return
        except OSError:
            if time.monotonic() > until:
                break
        time.sleep(0.05)
    raise ConflictError("another copy of the app is saving the vault: try again in a moment")


@contextmanager
def live_vault_kept(live: Path, incoming: Path) -> Iterator[None]:
    """Around replacing the data folder ``live`` by ``incoming`` (a restore, a put back): passwords
    saved since the backup must not disappear with it. Holds the vault's lock until the folders
    are swapped, so another running copy cannot save in between."""
    here = VaultStore(live)
    if here.read() is None and not here.has_versions():
        yield
        return
    if os.name != "posix":  # an open lock file would stop the folder from being renamed
        here.carry_into(VaultStore(incoming))
        yield
        return
    with here.exclusive():
        here.carry_into(VaultStore(incoming))
        yield
