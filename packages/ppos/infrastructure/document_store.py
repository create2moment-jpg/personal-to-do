"""Content-addressed store for original documents inside LOCAL_DATA_DIR."""

from __future__ import annotations

import errno
import os
import re
import stat
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from pathlib import Path

from ppos.infrastructure.restore_count import RESTORE_EPOCH_FILE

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


# Removing and writing relative to an open folder. Windows has no such thing.
_DIR_FD = {os.open, os.unlink, os.stat, os.mkdir, os.rename, os.utime} <= os.supports_dir_fd
_MARKS = (RESTORE_EPOCH_FILE, "config/install_id")  # which data a folder holds


def _mark(name: str, root: Path, fd: int | None) -> str:
    try:
        if fd is None:
            return (root / name).read_text(encoding="utf-8").strip()
        with os.fdopen(os.open(name, os.O_RDONLY, dir_fd=fd), encoding="utf-8") as f:
            return f.read().strip()
    except (FileNotFoundError, ValueError):
        return ""


class Held:
    """The picture or file folder that was there when this was opened. What is checked through it
    and what is removed through it are the same files, also when the data folder is swapped from
    outside meanwhile (``dir_fd``); where there is no ``dir_fd``, ``same`` is asked right before."""

    def __init__(self, store: DocumentStore, stamp: tuple[str, ...]) -> None:
        self._store = store
        self._stamp = stamp
        self._root: int | None = None
        self._folders: dict[str, int] = {}
        self._gone = False
        if _DIR_FD:
            try:
                self._root = os.open(store.root, os.O_RDONLY)
                self._folders["."] = os.open(store.folder, os.O_RDONLY, dir_fd=self._root)
            except FileNotFoundError:
                self._gone = True

    def same(self) -> bool:
        """Is it still the data the caller looked at?"""
        if self._gone:
            return False
        return tuple(_mark(n, self._store.root, self._root) for n in _MARKS) == self._stamp

    def _at(self, rel: str) -> tuple[int, str]:
        """(open folder of the file, its name in it)"""
        self._store.path(rel)  # it must not leave the store
        folder, _, name = rel.removeprefix(f"{self._store.folder}/").rpartition("/")
        folder = folder or "."
        if folder not in self._folders:
            self._folders[folder] = os.open(folder, os.O_RDONLY, dir_fd=self._folders["."])
        return self._folders[folder], name

    def place(self, rel: str) -> tuple[int | None, str]:
        """(open folder, name in it) to write ``rel`` to, its folders made; without ``dir_fd``
        (None, the whole path)."""
        if self._gone:
            raise FileNotFoundError(errno.ENOENT, "the data was replaced", rel)
        path = self._store.path(rel)
        if self._root is None:
            _make_below(path.parent, self._store.root.resolve())
            return None, str(path)
        *parts, name = rel.removeprefix(f"{self._store.folder}/").split("/")
        above = "."
        for i, part in enumerate(parts):
            here = "/".join(parts[: i + 1])
            if here not in self._folders:
                with suppress(FileExistsError):
                    os.mkdir(part, 0o700, dir_fd=self._folders[above])
                self._folders[here] = os.open(part, os.O_RDONLY, dir_fd=self._folders[above])
            above = here
        return self._folders[above], name

    def write(self, rel: str, data: bytes, when: float | None = None) -> None:
        """``write_checked`` into this folder, only while the data is still the same."""
        self._store.write_checked(rel, data, self, when)

    def read(self, rel: str) -> bytes:
        if self._gone:
            raise FileNotFoundError(rel)
        if self._root is None:
            return self._store.read(rel)
        fd, name = self._at(rel)
        with os.fdopen(os.open(name, os.O_RDONLY, dir_fd=fd), "rb") as f:
            return f.read()

    def delete(self, rel: str) -> bool:
        """Remove it, only while the data is still the same; whether something went."""
        return self._store.delete(rel, self)

    def unlink(self, rel: str) -> bool:
        if self._gone:
            return False
        try:
            if self._root is None:
                path = self._store.path(rel)
                if not self.same():
                    return False
                path.unlink()
            else:
                fd, name = self._at(rel)  # opened first, compared after: then it is this data's
                if not self.same():
                    return False
                os.unlink(name, dir_fd=fd)
        except FileNotFoundError:
            return False
        return True

    def close(self) -> None:
        for fd in (*self._folders.values(), self._root):
            if fd is not None:
                os.close(fd)
        self._folders, self._root = {}, None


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


def _make_below(folder: Path, data_dir: Path) -> None:
    """Make ``folder``, never the data folder itself: between the two renames of a restore there is
    none, and one made then would stop the restore."""
    if folder.is_dir():
        return
    if folder in (data_dir, folder.parent):
        raise FileNotFoundError(errno.ENOENT, "the data folder is not there", str(data_dir))
    _make_below(folder.parent, data_dir)
    folder.mkdir(exist_ok=True, mode=0o700)  # no parents: one that just went stays away


class DocumentStore:
    def __init__(self, data_dir: Path, folder: str = "documents") -> None:
        self.root = data_dir
        self.folder = folder
        self.base = data_dir / folder

    def save(self, sha256: str, ext: str, data: bytes) -> str:
        rel = Path(self.folder) / sha256[:2] / f"{sha256}{ext}"
        path = self.root / rel
        _make_below(path.parent, self.root)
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

    def write_checked(
        self,
        rel: str,
        data: bytes,
        held: Held | None = None,
        when: float | None = None,
    ) -> None:
        """Write a file so that it survives a crash, and prove that it can be read again. Raises
        ``OSError`` otherwise; what was there before is only replaced by a complete file. With
        ``held``: into the folder that was opened, and not once the data was replaced. ``when``:
        the file's time."""
        folder: int | None = None
        if held is None:
            path = self.path(rel)
            _make_below(path.parent, self.root.resolve())
            name = str(path)
        else:
            folder, name = held.place(rel)
        tmp = name + ".part"
        flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_BINARY", 0)

        def in_folder(file: str, how: int) -> int:
            return os.open(file, how, 0o600, dir_fd=folder)

        def put() -> None:
            if held is not None and not held.same():
                raise FileNotFoundError(errno.ENOENT, "the data was replaced", rel)
            os.replace(tmp, name, src_dir_fd=folder, dst_dir_fd=folder)

        try:
            if held is not None and not held.same():
                raise FileNotFoundError(errno.ENOENT, "the data was replaced", rel)
            with os.fdopen(in_folder(tmp, flags), "wb") as f:
                _own(f.fileno())
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
                binary = os.O_RDONLY | getattr(os, "O_BINARY", 0)
                with os.fdopen(in_folder(tmp, binary), "rb") as back:
                    if back.read() != data:
                        raise OSError(f"{Path(name).name} could not be read back as it was written")
                if when is not None:
                    os.utime(tmp, (when, when), dir_fd=folder)
                if os.name == "posix":
                    put()
            if os.name != "posix":
                put()
        except BaseException:
            with suppress(OSError):
                os.unlink(tmp, dir_fd=folder)
            raise
        if folder is not None:
            os.fsync(folder)
            return
        for above in (Path(name).parent, *Path(name).parent.parents):
            with suppress(OSError):  # not possible on Windows
                fd = os.open(above, os.O_RDONLY)
                try:
                    os.fsync(fd)
                finally:
                    os.close(fd)
            if above == self.root:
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

    def delete(self, rel: str, held: Held) -> bool:
        """One removal. There is no way to remove a file without a ``held`` folder."""
        return held.unlink(rel)

    def stamp(self) -> tuple[str, ...]:
        """Which data is here now. Taken before looking at what may be removed."""
        return tuple(_mark(n, self.root, None) for n in _MARKS)

    @contextmanager
    def held(self, stamp: tuple[str, ...]) -> Iterator[Held]:
        """To remove files after a look made at ``stamp``. Nothing is removed any other way."""
        held = Held(self, stamp)
        try:
            yield held
        finally:
            held.close()
