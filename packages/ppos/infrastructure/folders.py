# Folder handles (dir_fd) need the os functions, so that no link is ever followed.
# ruff: noqa: PTH116
"""Walking and deleting a folder without ever following a link or going into a mounted disk.

A bind mount of the same disk has the same device number as everything around it, so on Linux the
mount's own number (``mnt_id``) is compared, folder by folder, just before going in. Where it cannot
be told, the folder counts as mounted: nothing is deleted on a guess.
"""

from __future__ import annotations

import os
import shutil
import stat
import sys
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from pathlib import Path


class MountedError(OSError):
    """Something is mounted there, or that cannot be told."""


def mount_id(folder: int) -> int | None:
    """The number of the mount the open folder is on; None: unknown."""
    if not sys.platform.startswith("linux"):  # no bind mounts: a mount has its own device number
        return os.fstat(folder).st_dev
    try:
        text = Path(f"/proc/self/fdinfo/{folder}").read_text(encoding="ascii")
        return int(text.split("mnt_id:", 1)[1].split()[0])
    except (OSError, ValueError, IndexError):
        return None


def open_dir(name: str | Path, parent: int | None = None) -> int:
    """An open folder; inside ``parent`` a link is refused."""
    flags = os.O_RDONLY | os.O_DIRECTORY | (os.O_NOFOLLOW if parent is not None else 0)
    return os.open(name, flags, dir_fd=parent)


def mount_of(path: Path) -> int | None:
    """``mount_id`` of the folder at ``path``."""
    if os.name != "posix":
        return os.stat(path).st_dev
    handle = open_dir(path)
    try:
        return mount_id(handle)
    finally:
        os.close(handle)


@contextmanager
def below(parent: int, name: str, mount: int | None) -> Iterator[int]:
    """The folder ``name`` in ``parent``, opened only when it is on the mount ``mount``."""
    handle = open_dir(name, parent)
    try:
        if mount is None or mount_id(handle) != mount:
            raise MountedError(f"a disk or folder is mounted at “{name}”")
        yield handle
    finally:
        os.close(handle)


def entries(folder: int, mount: int | None) -> Iterator[os.stat_result]:
    """All below the open folder. A link is an entry, never entered. Raises ``MountedError``."""
    for name in os.listdir(folder):
        info = os.stat(name, dir_fd=folder, follow_symlinks=False)
        if stat.S_ISDIR(info.st_mode):
            with below(folder, name, mount) as sub:
                yield from entries(sub, mount)
        yield info


def all_below(folder: int, mount: int | None, owner: int) -> bool:
    """Is everything below this user's? Raises ``MountedError``."""
    return all(info.st_uid == owner for info in entries(folder, mount))


def empty(folder: int, mount: int | None, keep: tuple[str, ...] = ()) -> None:
    """Remove what is in the open folder, as far as it goes; a mounted folder stays, untouched."""
    for name in os.listdir(folder):
        if name in keep:
            continue
        with suppress(OSError):
            if stat.S_ISDIR(os.stat(name, dir_fd=folder, follow_symlinks=False).st_mode):
                with below(folder, name, mount) as sub:  # looked at again, just before going down
                    empty(sub, mount)
                os.rmdir(name, dir_fd=folder)
            else:
                os.unlink(name, dir_fd=folder)


def remove_tree(path: Path) -> None:
    """Delete the folder and all in it: nothing at all when anything is mounted in it or on it.
    Raises OSError when it, or part of it, stays."""
    if os.name != "posix":
        shutil.rmtree(path)
        return
    parent = open_dir(path.parent)
    try:
        mount = mount_id(parent)
        with below(parent, path.name, mount) as folder:
            for _ in entries(folder, mount):  # all of it is looked at before anything goes
                pass
            empty(folder, mount)
        os.rmdir(path.name, dir_fd=parent)
    finally:
        os.close(parent)


def discard(path: Path) -> None:
    """``remove_tree``, where what stays is no error."""
    with suppress(OSError):
        remove_tree(path)
