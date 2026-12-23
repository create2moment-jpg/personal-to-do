"""Content-addressed store for original documents inside LOCAL_DATA_DIR."""

from __future__ import annotations

import os
from contextlib import suppress
from pathlib import Path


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
            tmp.write_bytes(data)
            if os.name == "posix":
                tmp.chmod(0o600)
            tmp.replace(path)  # atomic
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
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
            if tmp.read_bytes() != data:
                raise OSError(f"{path.name} could not be read back as it was written")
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

    def modified(self, rel: str) -> float | None:
        """When the file was last written or touched; None when it is not there."""
        try:
            return self.path(rel).stat().st_mtime
        except FileNotFoundError:
            return None

    def set_modified(self, rel: str, when: float) -> None:
        os.utime(self.path(rel), (when, when))

    def delete(self, rel: str) -> None:
        self.path(rel).unlink(missing_ok=True)
