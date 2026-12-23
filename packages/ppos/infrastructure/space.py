"""Where the space of the data folder goes, in bytes. Sizes only: no file is opened."""

from __future__ import annotations

from pathlib import Path

from ppos.domain.pictures import MIME_PICTURE_ENDINGS
from ppos.infrastructure.backup import list_backups
from ppos.infrastructure.config import Settings


def _size(path: Path) -> int:
    try:
        return path.stat().st_size if path.is_file() and not path.is_symlink() else 0
    except FileNotFoundError:
        return 0


def measure(settings: Settings) -> dict[str, int]:
    root = settings.local_data_dir
    out = dict.fromkeys(("database", "pictures", "files", "encrypted", "documents"), 0)
    db = settings.db_path
    out["database"] = sum(_size(db.with_name(db.name + end)) for end in ("", "-wal", "-shm"))
    for folder in ("note-files", "boards"):
        for path in (root / folder).rglob("*"):
            if path.suffix == ".enc":
                out["encrypted"] += _size(path)
            elif path.suffix.lstrip(".") in MIME_PICTURE_ENDINGS:
                out["pictures"] += _size(path)
            else:
                out["files"] += _size(path)
    out["documents"] = sum(_size(p) for p in (root / "documents").rglob("*"))
    backups = list_backups(settings)
    out["backups"] = sum(b.size for b in backups)
    out["backup_count"] = len(backups)
    return out
