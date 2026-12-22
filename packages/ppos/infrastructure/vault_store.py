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
from ppos.domain.secrets_vault import VaultFileError
from ppos.infrastructure.age_cipher import work_factor
from ppos.shared.errors import ConflictError, NotFoundError

FOLDER = "vault"
NAME = "vault.age"
VERSIONS = "versions"
LOCK = ".lock"
LOCK_WAIT = 30.0  # seconds: another copy of the app may be saving
MAX_FILE = 64 * 1024 * 1024
_VERSION = re.compile(r"vault-(\d{8}T\d{12}Z)-([0-9a-f]{64})(\.outside)?\.age")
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

    # ---------------------------------------------------------------- reading
    def read(self) -> VaultFile | None:
        blob = self._read(self._path)
        return None if blob is None else VaultFile(blob, _digest(blob))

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

    def versions(self) -> list[VaultVersion]:
        """Newest first. ``intact``: the content still has the checksum in the name.
        ``saved_here`` False: it was found in place of our file (a restored or a damaged one)."""
        out = []
        for path in self._version_files():
            stamp, digest, outside = _VERSION.fullmatch(path.name).groups()  # type: ignore[union-attr]
            blob = self._read(path)
            if blob is None:
                continue
            at = datetime.strptime(stamp, "%Y%m%dT%H%M%S%fZ").replace(tzinfo=timezone.utc)
            out.append(VaultVersion(path.name, at, len(blob), _digest(blob) == digest, not outside))
        return sorted(out, key=lambda v: v.name, reverse=True)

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
            problem = ""
            try:
                for folder in (self._dir, self._versions):
                    folder.mkdir(parents=True, exist_ok=True)
                    if os.name == "posix":
                        folder.chmod(0o700)
                fd = os.open(self._dir / LOCK, os.O_RDWR | os.O_CREAT, 0o600)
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

    def restore(self, name: str) -> None:
        """Make a previous version the current file. What it replaces is kept as well."""
        if not _VERSION.fullmatch(name):
            raise NotFoundError("vault version", "with that name")
        with self.exclusive():
            blob = self._read(self._versions / name)
            if blob is None:
                raise NotFoundError("vault version", name)
            if f"-{_digest(blob)}." not in name:
                raise VaultFileError("this version is damaged: choose another one")
            current = self.read()
            outside = name.endswith(".outside.age")
            self._write(blob, current.digest if current else None, outside=outside)

    def _keep(self, blob: bytes, *, outside: bool) -> None:
        digest = _digest(blob)
        same = [p for p in self._version_files() if f"-{digest}." in p.name]
        if any(self._read(p) == blob for p in same):  # compared: a damaged copy does not count
            return
        now = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        end = ".outside.age" if outside else ".age"
        self._replace(self._versions / f"vault-{now}-{digest}{end}", blob)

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
