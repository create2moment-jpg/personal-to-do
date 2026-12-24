"""Scratch folders in ``PPOS_STAGING_DIR`` and what a killed process leaves there (B-165).

They hold unencrypted copies of the data, and several installations may share that folder. So a
folder is removed only when all of this is true:

* it lies directly in a place this installation used, and is a real folder of this user;
* its note (``MARKER``) says that this installation, this data folder, on this computer made that
  folder, by that name;
* its lock (``LOCK``) can be taken, so no process works in it any more. The note is written only
  once the lock is held;
* everything in it is this user's.

Everything else is left alone and named in Settings. Nothing is decided by a date or the clock.
"""

# Folder handles (dir_fd) need the os functions, so that no link is ever followed.
# ruff: noqa: PTH100, PTH108, PTH117, PTH208

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import socket
import stat
import time
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from dataclasses import dataclass, field
from functools import partial
from pathlib import Path
from typing import Any

from ppos.infrastructure.config import Settings, is_inside
from ppos.infrastructure.pairing import install_id
from ppos.infrastructure.synced_folders import ask

STAGING_ENV = "PPOS_STAGING_DIR"  # optional: scratch for backups/decryption (not for the swap)
PREFIX = "ppos-scratch-"
MARKER = ".ppos-scratch.json"  # who made the folder
LOCK = ".in-use"  # held by the process that works in it; a killed process lets it go
PLACES_FILE = "config/staging-places.json"  # where this installation has had such folders
_KEEP_PLACES = 20
_MARKER_LIMIT = 4096
_WAIT = 2.0  # seconds for all places together: a folder on a dead mount can block for ever
# the folders this process works in now, each by its own full path; for where a lock cannot say it
# (on some network file systems a process can take its own lock a second time)
_ACTIVE: set[Path] = set()

_OWNER = re.compile(r"-(\d+)-(\d+)-[^-]+$")
# scratch of a version from before the notes: ".<data folder>.tmp-<kind>-…"
_OLD_NAME = re.compile(r"\..+\.tmp-(backup|encrypt|decrypt|look|copy|verify|upload|restore-new)-.*")

_NO_NOTE = (
    "Nothing says which installation made it (an earlier version, or it was cut off at the very "
    "start)"
)
_BAD_NOTE = "Its note of who made it is damaged or unknown"
_OTHER_INSTALLATION = "Another installation of Personal OS made it"
_OTHER_COMPUTER = "It was made on a computer or container with another name"
_OTHER_USER = "It belongs, wholly or in part, to another user of this computer"
_LINK = "It is a link or a file, not a folder that Personal OS made"
_UNSURE = "Personal OS cannot tell whether it is still in use"
_OURS = (
    "A copy, backup or restore was cut off. It is removed at the next start; if it is still here "
    "after that, it could not be removed"
)


def process_tag(pid: int) -> str:
    """Names one process: its number and when it started, as numbers are used again."""
    started = "0"
    with suppress(OSError, IndexError):  # Linux only; elsewhere the number has to do
        text = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8", errors="replace")
        started = text.rpartition(")")[2].split()[19]
    return f"{pid}-{started}"


def process_alive(pid: Any) -> bool:
    """Is that ANOTHER process that runs now?"""
    try:
        if int(pid) in (0, os.getpid()):
            return False
        os.kill(int(pid), 0)
    except PermissionError:  # it runs, as another user
        return True
    except (OSError, ValueError, TypeError, OverflowError):
        return False
    return True


def name_in_use(scratch: Path) -> bool:
    """Is this, by its name, the scratch folder of ANOTHER process that is still at work?"""
    owner = _OWNER.search(scratch.name)
    if os.name != "posix" or owner is None:
        return False
    pid = int(owner[1])
    return process_alive(pid) and process_tag(pid) == f"{owner[1]}-{owner[2]}"


@dataclass(frozen=True)
class _Me:
    install: str
    data: str
    host: str
    root: Path = field(compare=False)


def _me(settings: Settings) -> _Me:
    root = settings.local_data_dir
    return _Me(install_id(settings), str(root.resolve()), socket.gethostname(), root)


def configured() -> Path | None:
    value = os.environ.get(STAGING_ENV)
    return Path(os.path.abspath(value)) if value else None


# ------------------------------------------------------------------- places
def _read_places(path: Path) -> list[str] | None:
    """None: there is a file, and it cannot be understood."""
    try:
        places = json.loads(path.read_text(encoding="utf-8"))["places"]
        if not all(isinstance(p, str) and os.path.isabs(p) for p in places):
            return None
        return list(places)
    except FileNotFoundError:
        return []
    except (OSError, ValueError, KeyError, TypeError):
        return None


def remember(settings: Settings) -> None:
    """Keep the place that is set now, so its leftovers are found when the setting has changed.
    Best effort: a backup does not fail for it."""
    place = configured()
    if place is None:
        return
    path = settings.local_data_dir / PLACES_FILE
    if str(place) in (_read_places(path) or []):
        return
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        lock = settings.local_data_dir / "cache" / "staging-places.lock"
        lock.parent.mkdir(parents=True, exist_ok=True)
        with lock.open("a") as fh:
            with suppress(ImportError, OSError):
                import fcntl

                fcntl.flock(fh, fcntl.LOCK_EX)  # the app and `ppos backup` may both add one
            places = _read_places(path)
            if places is None:  # keep it for a person to read, and start a new list
                path.replace(path.with_name(f"{path.name}.damaged"))
                places = []
            places = [p for p in places if p != str(place)] + [str(place)]
            tmp = path.with_name(f"{path.name}.tmp")
            tmp.write_text(json.dumps({"places": places[-_KEEP_PLACES:]}), encoding="utf-8")
            tmp.replace(path)
    except OSError:
        logging.getLogger("ppos.backup").warning("the scratch folder's place could not be noted")


def _places(settings: Settings) -> list[Path]:
    known = _read_places(settings.local_data_dir / PLACES_FILE) or []
    now = configured()
    return [Path(p) for p in dict.fromkeys([*([str(now)] if now else []), *known])]


def used(settings: Settings, folder: Path) -> bool:
    """Is this folder, or was it, a place for scratch from ``PPOS_STAGING_DIR``?"""
    same = os.path.realpath(folder)
    return any(os.path.realpath(p) == same for p in _places(settings))


# ------------------------------------------------------------------- at work
def _lock_and_note(settings: Settings, path: Path) -> int | None:
    """The open, locked lock file. Without a lock no note is written, so the folder can never be
    taken for one that may be removed."""
    try:
        import fcntl

        fd = os.open(path / LOCK, os.O_RDWR | os.O_CREAT | os.O_EXCL, 0o600)
    except (ImportError, OSError):  # Windows, a full disk
        return None
    try:
        for attempt in range(100):  # whoever looks at the folder holds it for a moment only
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if attempt == 99:
                    return fd
                time.sleep(0.02)
        me = _me(settings)
        note = {
            "app": "personal-os",
            "version": 1,
            "install": me.install,
            "data": me.data,
            "host": me.host,
            "name": path.name,
            "process": process_tag(os.getpid()),
        }
        tmp = path / f"{MARKER}.tmp"
        tmp.write_text(json.dumps(note), encoding="utf-8")
        tmp.replace(path / MARKER)  # it appears whole, or not at all
    except OSError:  # a full disk, or a file system without locks
        pass
    return fd


def _remove_own(path: Path) -> None:
    """The end of the work here. The note goes last: while anything is left, it says whose it is."""
    with suppress(OSError):
        for entry in list(os.scandir(path)):
            if entry.name in (MARKER, LOCK):
                continue
            if entry.is_dir(follow_symlinks=False):
                shutil.rmtree(entry.path, ignore_errors=True)
            else:
                with suppress(OSError):
                    os.unlink(entry.path)
        if set(os.listdir(path)) <= {MARKER, LOCK}:
            for name in (MARKER, LOCK):
                (path / name).unlink(missing_ok=True)
            path.rmdir()


@contextmanager
def held(settings: Settings, path: Path) -> Iterator[None]:
    """For the time of the work in ``path``, a new folder in ``PPOS_STAGING_DIR``."""
    _ACTIVE.add(path)
    fd: int | None = None
    try:
        fd = _lock_and_note(settings, path)
        yield
    finally:
        try:
            _remove_own(path)
        finally:
            _ACTIVE.discard(path)
            if fd is not None:
                os.close(fd)


# ------------------------------------------------------------------- leftovers
def _open_dir(name: str | Path, parent: int | None = None) -> int:
    flags = os.O_RDONLY | os.O_DIRECTORY | (os.O_NOFOLLOW if parent is not None else 0)
    return os.open(name, flags, dir_fd=parent)


def _read_note(folder: int) -> dict[str, Any] | str:
    """The note, or why it does not count."""
    try:
        fd = os.open(MARKER, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    except FileNotFoundError:
        return _NO_NOTE
    except OSError:
        return _BAD_NOTE
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size > _MARKER_LIMIT:
            return _BAD_NOTE
        if info.st_uid != os.getuid():
            return _OTHER_USER
        note = json.loads(os.read(fd, _MARKER_LIMIT).decode("utf-8"))
    except (OSError, ValueError, RecursionError):
        return _BAD_NOTE
    finally:
        os.close(fd)
    if not (
        isinstance(note, dict)
        and note.get("app") == "personal-os"
        and note.get("version") == 1
        and all(isinstance(note.get(k), str) for k in ("install", "data", "host", "name"))
        and isinstance(note.get("process"), str)
        and re.fullmatch(r"\d{1,10}-\d+", note["process"])
    ):
        return _BAD_NOTE
    return note


def _take_lock(folder: int, *, to_remove: bool) -> int | bool | None:
    """The locked file (keep it open while removing); False: held by a process at work; None:
    nothing can be told."""
    try:
        import fcntl

        mode = os.O_RDWR if to_remove else os.O_RDONLY
        fd = os.open(LOCK, mode | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    except (ImportError, OSError):
        return None
    try:
        if stat.S_ISREG(os.fstat(fd).st_mode):
            fcntl.flock(fd, (fcntl.LOCK_EX if to_remove else fcntl.LOCK_SH) | fcntl.LOCK_NB)
            return fd
    except BlockingIOError:
        os.close(fd)
        return False
    except OSError:
        pass
    os.close(fd)
    return None


def _all_mine(folder: int, device: int) -> bool:
    """Everything below is this user's, on the same disk (nothing is mounted in it)."""
    for name in os.listdir(folder):
        info = os.stat(name, dir_fd=folder, follow_symlinks=False)
        if info.st_uid != os.getuid() or info.st_dev != device:
            return False
        if stat.S_ISDIR(info.st_mode):
            sub = _open_dir(name, folder)
            try:
                if not _all_mine(sub, device):
                    return False
            finally:
                os.close(sub)
    return True


def _empty(folder: int, keep: tuple[str, ...] = ()) -> None:
    """Remove what is in the folder, by its open handle: a link is removed, never followed."""
    for name in os.listdir(folder):
        if name in keep:
            continue
        with suppress(OSError):
            if stat.S_ISDIR(os.stat(name, dir_fd=folder, follow_symlinks=False).st_mode):
                sub = _open_dir(name, folder)
                try:
                    _empty(sub)
                finally:
                    os.close(sub)
                os.rmdir(name, dir_fd=folder)
            else:
                os.unlink(name, dir_fd=folder)


@dataclass(frozen=True)
class _Seen:
    why: str | None  # why it is named; None: there is nothing to say (gone, or in use)
    at_work: bool = False  # this installation works in it now


def _look_at(me: _Me, place: int, path: Path, *, remove: bool) -> _Seen:
    """One folder named like one of ours. With ``remove`` it goes, if it is proven to be ours."""
    if path in _ACTIVE:
        return _Seen(None, at_work=True)
    try:
        info = os.stat(path.name, dir_fd=place, follow_symlinks=False)
        if not stat.S_ISDIR(info.st_mode):
            return _Seen(_LINK)
        if info.st_uid != os.getuid():
            return _Seen(None) if name_in_use(path) else _Seen(_OTHER_USER)
        folder = _open_dir(path.name, place)
    except FileNotFoundError:
        return _Seen(None)
    except OSError:
        return _Seen(_UNSURE)
    lock: int | bool | None = None
    try:
        note = _read_note(folder)
        if isinstance(note, str):  # by its name, the best that can be said
            return _Seen(None, at_work=True) if name_in_use(path) else _Seen(note)
        ours = note["install"] == me.install and note["data"] == me.data
        same_computer = note["host"] == me.host
        pid, _, started = note["process"].partition("-")
        # a lock is not kept by every file system, so the process is asked too
        running = (
            same_computer
            and started != "0"
            and process_alive(pid)
            and process_tag(int(pid)) == note["process"]
        )
        lock = _take_lock(folder, to_remove=remove and ours and same_computer and not running)
        if running or lock is False:
            return _Seen(None, at_work=ours)
        if note["name"] != path.name:
            return _Seen(_BAD_NOTE)
        if not ours:
            return _Seen(_OTHER_INSTALLATION)
        if not same_computer:
            return _Seen(_OTHER_COMPUTER)
        if lock is None:
            return _Seen(_UNSURE if not remove else _OURS)
        if not _all_mine(folder, info.st_dev):
            return _Seen(_OTHER_USER)
        if not remove:
            return _Seen(_OURS)
        _empty(folder, keep=(MARKER, LOCK))
        if set(os.listdir(folder)) <= {MARKER, LOCK}:  # the note goes last
            for name in (MARKER, LOCK):
                os.unlink(name, dir_fd=folder)
            os.rmdir(path.name, dir_fd=place)
            return _Seen(None)
        return _Seen(_OURS)
    except OSError:  # read-only, an input/output error
        return _Seen(_OURS)
    finally:
        if lock is not None and lock is not False:
            os.close(lock)
        os.close(folder)


def _clean_place(me: _Me, place: Path) -> bool:
    """Remove this installation's leftovers in one place; True when it works there now."""
    at_work = False
    try:
        if os.name != "posix" or not place.is_dir():
            return False  # without folder handles and locks nothing can be proven
        handle = _open_dir(place)
        try:
            for name in os.listdir(handle):
                if name.startswith(PREFIX):
                    at_work |= _look_at(me, handle, place / name, remove=True).at_work
                elif name.startswith(f".{me.root.name}.tmp-") and name_in_use(place / name):
                    at_work = True  # a version from before the notes works there now
        finally:
            os.close(handle)
    except OSError:
        logging.getLogger("ppos.backup").warning("the scratch folder %s cannot be read", place)
    return at_work


def clean(settings: Settings) -> bool:
    """Remove what killed processes of this installation left in the places it used. True when one
    of its processes is at work there, or a place did not answer in time (so nothing is known)."""
    places = _places(settings)
    if not places or not settings.local_data_dir.is_dir():
        return False  # without a data folder nothing can be proven, and none is made for this
    me = _me(settings)
    asked = {f"scratch clean {me.data} {p}": partial(_clean_place, me, p) for p in places}
    answers = ask(asked, _WAIT)
    return len(answers) < len(asked) or any(answers.values())


def _beside_data(me: _Me, path: Path) -> bool:
    """The data folder itself and what belongs beside it, when the place is its parent."""
    name = me.root.name
    return path.parent == me.root.parent and (
        path.name == name or path.name.startswith((f"{name}.", f".{name}."))
    )


def _list_place(me: _Me, place: Path, current: bool) -> tuple[list[tuple[str, str]], list[str]]:
    named: list[tuple[str, str]] = []
    other: list[str] = []
    try:
        if not place.is_dir():
            return named, other
        handle = _open_dir(place) if os.name == "posix" else None
        try:
            for name in sorted(os.listdir(place if handle is None else handle)):
                path = place / name
                if name.startswith(PREFIX):
                    if handle is None:
                        why = None if path in _ACTIVE else _NO_NOTE
                    else:
                        why = _look_at(me, handle, path, remove=False).why
                    if why:
                        named.append((str(path), why))
                elif _OLD_NAME.fullmatch(name):
                    own = _OWNER.search(name)
                    mine_now = own is not None and f"{own[1]}-{own[2]}" == process_tag(os.getpid())
                    if not mine_now and not name_in_use(path):
                        named.append((str(path), _NO_NOTE))
                elif current and not is_inside(place, me.root) and not _beside_data(me, path):
                    other.append(str(path))
        finally:
            if handle is not None:
                os.close(handle)
    except OSError:
        named.append((str(place), "This scratch folder cannot be read"))
    return named, other


def leftovers(settings: Settings) -> tuple[list[dict[str, str]], list[str]]:
    """For Settings: what may hold unencrypted data and is left alone (with why), and whatever else
    is in the folder that is set now. Changes nothing."""
    places = _places(settings)
    if not places or not settings.local_data_dir.is_dir():
        return [], []
    me, now = _me(settings), configured()
    asked = {f"scratch list {me.data} {p}": partial(_list_place, me, p, p == now) for p in places}
    answers = ask(asked, _WAIT).values()
    return (
        [{"path": _text(path), "why": why} for named, _ in answers for path, why in named],
        [_text(path) for _, other in answers for path in other],
    )


def _text(path: str) -> str:
    """A name that is not valid UTF-8 cannot be sent to the page as it is."""
    return path.encode("utf-8", "replace").decode("utf-8")
