"""Content-addressed store for original documents inside LOCAL_DATA_DIR."""

from __future__ import annotations

import os
import re
import stat
from collections.abc import Iterator
from contextlib import suppress
from pathlib import Path

try:
    import fcntl
except ImportError:  # Windows: a file that is open cannot be removed anyway
    fcntl = None  # type: ignore[assignment]

# an unfinished write of a picture or file: <hash>.<ending>.part
_PART = re.compile(r"[0-9a-f]{64}\.[a-z0-9]{1,10}\.part")


def _own(fd: int) -> None:
    """Say that this unfinished file is being written, until it is closed."""
    if fcntl is not None:
        fcntl.flock(fd, fcntl.LOCK_EX)


def sweep_parts(data_dir: Path) -> int:
    """Remove what a killed upload left behind in the folders of pictures and files: readable half
    files. Only names of exactly that shape, only there, and none that somebody is writing."""
    removed = 0
    for folder in ("note-files", "boards"):
        base = data_dir / folder
        for path in [*base.glob("??/*.part"), *base.glob("locked/??/*.part")]:
            if not _PART.fullmatch(path.name) or path.is_symlink() or not path.is_file():
                continue
            with suppress(OSError):  # owned, or gone meanwhile
                if fcntl is None:
                    path.unlink()
                else:
                    with path.open("rb") as f:
                        fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                        path.unlink()
                removed += 1
    return removed


class DocumentStore:
    def __init__(self, data_dir: Path, folder: str = "documents") -> None:
        self.root = data_dir
        self.folder = folder
        self.base = data_dir / folder

    def save(self, sha256: str, ext: str, data: bytes) -> str:
        rel = Path(self.folder) / sha256[:2] / f"{sha256}{ext}"
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        if not path.exists():
            tmp = path.with_suffix(path.suffix + ".part")
            with tmp.open("wb") as f:
                _own(f.fileno())
                if os.name == "posix":
                    tmp.chmod(0o600)
                f.write(data)
                f.flush()
                if os.name == "posix":
                    tmp.replace(path)  # atomic, while it is still ours
            if os.name != "posix":
                tmp.replace(path)
        return rel.as_posix()

    def write_checked(self, rel: str, data: bytes) -> None:
        """Write a file so that it survives a crash, and prove that it can be read again. Raises
        ``OSError`` otherwise; what was there before is only replaced by a complete file."""
        path = self.path(rel)
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        tmp = path.with_name(path.name + ".part")
        try:
            fd = os.open(
                tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_BINARY", 0), 0o600
            )
            with os.fdopen(fd, "wb") as f:
                _own(f.fileno())
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
                if tmp.read_bytes() != data:
                    raise OSError(f"{path.name} could not be read back as it was written")
                if os.name == "posix":
                    tmp.replace(path)
            if os.name != "posix":
                tmp.replace(path)
        except BaseException:
            with suppress(OSError):
                tmp.unlink(missing_ok=True)
            raise
        for folder in (path.parent, *path.parent.parents):
            with suppress(OSError):  # not possible on Windows
                fd = os.open(folder, os.O_RDONLY)
                try:
                    os.fsync(fd)
                finally:
                    os.close(fd)
            if folder == self.root:
                break

    def exists(self, rel: str) -> bool:
        return self.path(rel).is_file()

    def any_in(self, rel: str) -> bool:
        folder = self.path(rel)
        return folder.is_dir() and any(folder.iterdir())

    def read(self, rel: str) -> bytes:
        return self.path(rel).read_bytes()

    def path(self, rel: str) -> Path:
        p = (self.root / rel).resolve()
        if not p.is_relative_to(self.base.resolve()):
            raise PermissionError("path escapes the document store")
        return p

    def listing(self) -> Iterator[tuple[str, int, float]]:
        """(path in the data folder, bytes, when written) of every finished file in the folder."""
        for path in [*self.base.glob("??/*"), *self.base.glob("locked/??/*.enc")]:
            if path.suffix == ".part" or path.is_symlink():
                continue
            with suppress(FileNotFoundError):  # moved meanwhile
                st = path.stat()
                if path.is_file():
                    yield path.relative_to(self.root).as_posix(), st.st_size, st.st_mtime

    def modified(self, rel: str) -> float | None:
        """When the file was last written or touched; None when it is not there."""
        try:
            return self.path(rel).stat().st_mtime
        except FileNotFoundError:
            return None

    def set_modified(self, rel: str, when: float) -> None:
        os.utime(self.path(rel), (when, when))

    def size(self, rel: str) -> tuple[int, float] | None:
        """(bytes, when written) of the file itself; None for anything else, a link included."""
        try:
            st = (self.root / rel).lstat()
        except (FileNotFoundError, NotADirectoryError):
            return None
        return (st.st_size, st.st_mtime) if stat.S_ISREG(st.st_mode) else None

    def delete(self, rel: str) -> bool:
        """Whether there was something to remove."""
        try:
            self.path(rel).unlink()
        except FileNotFoundError:
            return False
        return True
