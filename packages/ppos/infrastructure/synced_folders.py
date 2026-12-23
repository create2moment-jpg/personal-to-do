"""Folders that a sync program keeps in step with a cloud: OneDrive as a place for copies, and a
warning when the data itself lies in such a folder (B-139).

Only looks at names, mounts and the settings files of those programs on this computer. No network,
no sign-in. Of a settings file only the lines with a folder are kept (an old one of Nextcloud can
hold a password too); rclone's, with its keys, is not opened. It cannot see whether anything was
uploaded.
"""

from __future__ import annotations

import json
import os
import platform
import re
import threading
import time
from collections.abc import Callable, Iterator, Mapping
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Any, TypeVar

from ppos.infrastructure.config import Settings, is_inside

T = TypeVar("T")

SYSTEM = platform.system()
MOUNTS = Path("/proc/self/mounts")
SYSTEM_CONFIG = Path("/etc/onedrive/config")  # used by an account without settings of its own
ONEDRIVE = "OneDrive"
SUBFOLDER = "Personal OS copies"
# without it rclone sends the file at once and reads it from the cloud again
_RCLONE_CACHE = (
    "Start rclone with --vfs-cache-mode writes, or each copy is downloaded again for its check."
)
_ANSWER = 3.0  # seconds, for all questions of a page together: a dead mount can block for ever

# what the programs call their folders
_NAMES = (
    (ONEDRIVE, re.compile(r"^OneDrive($| - .+)")),
    ("Dropbox", re.compile(r"^Dropbox($| \(.+\)$|-)", re.IGNORECASE)),
    ("Google Drive", re.compile(r"^(Google ?Drive($|[ -])|My Drive$)", re.IGNORECASE)),
    ("iCloud Drive", re.compile(r"^(iCloud ?Drive|com~apple~CloudDocs|Mobile Documents)")),
    ("Nextcloud", re.compile(r"^Nextcloud($|[ -]?\d*$)", re.IGNORECASE)),
)
# Windows: opening the file calls it back from the cloud (RECALL_ON_DATA_ACCESS, RECALL_ON_OPEN,
# OFFLINE). macOS: SF_DATALESS.
_RECALLED = 0x0040_0000 | 0x0004_0000 | 0x0000_1000
_DATALESS = 0x4000_0000


@dataclass(frozen=True)
class Found:
    """A folder that OneDrive probably keeps in step; the person decides."""

    path: Path
    how: str
    note: str = ""

    @property
    def suggested(self) -> Path:
        return self.path / SUBFOLDER


@dataclass(frozen=True)
class SyncedRisk:
    """The live data, or backups that are not encrypted, lie in a synced folder."""

    title: str
    service: str
    path: Path
    message: str
    steps: tuple[str, ...]


@dataclass(frozen=True)
class _Mount:
    source: str
    path: Path
    kind: str


@dataclass(frozen=True)
class Service:
    """``sure``: a program's settings, a mount or the system says so, not only the name."""

    name: str
    sure: bool


class _Question:
    """One question about a place, in its own thread."""

    def __init__(self, work: Callable[[], Any]) -> None:
        self.answer: list[Any] = []
        self.gave_up = False  # somebody waited for it to the end already

        def run() -> None:
            with suppress(OSError, RuntimeError):
                self.answer.append(work())

        self.thread = threading.Thread(target=run, daemon=True, name="ppos-synced-folder")
        self.thread.start()


_open: dict[str, _Question] = {}
_open_lock = threading.Lock()


def ask(questions: Mapping[str, Callable[[], T]], limit: float) -> dict[str, T]:
    """Ask all at the same time and wait ``limit`` seconds in total. Missing in the answer: an
    error, or no answer. A question that is still open is not asked again: there is never a
    second thread that waits for the same place, and nobody waits for a hanging one twice."""
    end = time.monotonic() + limit
    asked: dict[str, _Question] = {}
    with _open_lock:
        for key in [k for k, q in _open.items() if not q.thread.is_alive()]:
            del _open[key]
        for key, work in questions.items():
            if key not in _open:
                _open[key] = _Question(work)
            asked[key] = _open[key]
    for q in asked.values():
        q.thread.join(0 if q.gave_up else max(0.0, end - time.monotonic()))
        q.gave_up = q.thread.is_alive()
    return {key: q.answer[0] for key, q in asked.items() if q.answer}


def _config_home() -> Path:
    return Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")


def _text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def _mounts() -> list[_Mount]:
    out = []
    for line in _text(MOUNTS).splitlines():
        parts = [re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), p) for p in line.split()]
        if len(parts) >= 3 and parts[2] in ("fuse.rclone", "fuse.onedriver"):
            out.append(_Mount(parts[0], Path(parts[1]), parts[2]))
    return out


def _linux_client() -> Iterator[Found]:
    """The OneDrive client for Linux (abraunegg): one settings folder for each account."""
    for folder in sorted(_config_home().glob("onedrive*")):
        config = folder / "config"
        if not any((folder / n).exists() for n in ("config", "refresh_token", "items.sqlite3")):
            continue
        config = config if config.is_file() else SYSTEM_CONFIG
        values = dict(re.findall(r'^\s*(\w+)\s*=\s*"(.*)"', _text(config), re.MULTILINE))
        text = values.get("sync_dir") or "~/OneDrive"
        with suppress(RuntimeError):  # "~someone" that does not exist
            path = Path(text.replace("$HOME", str(Path.home()))).expanduser()
            notes = []
            if values.get("download_only", "").lower() == "true":
                notes.append("It is set to download only, so copies would never leave here.")
            if values.get("skip_size", "0").strip() not in ("", "0"):
                notes.append(f"It leaves out files above {values['skip_size']} MB (skip_size).")
            if (folder / "sync_list").is_file():
                notes.append("It syncs only what its sync_list names: add the folder there.")
            yield Found(path, "OneDrive client for Linux", " ".join(notes))


def _candidates() -> Iterator[Found]:
    home = Path.home()
    if SYSTEM == "Windows":
        for name in ("OneDriveCommercial", "OneDriveConsumer", "OneDrive"):
            if value := os.environ.get(name):
                yield Found(Path(value), "OneDrive for Windows")
        return
    if SYSTEM == "Darwin":
        for path in sorted((home / "Library" / "CloudStorage").glob("OneDrive*")):
            yield Found(path, "OneDrive for Mac")
    else:
        yield from _linux_client()
        for m in _mounts():
            if m.kind == "fuse.onedriver":
                yield Found(m.path, "onedriver")
            else:
                note = "" if "onedrive" in m.source.lower() else "Only if this one is OneDrive. "
                yield Found(m.path, f"rclone, “{m.source}”", note + _RCLONE_CACHE)
    for path in sorted(home.glob("OneDrive*")):
        yield Found(path, "only the name looks like it")


def look(settings: Settings) -> tuple[list[Found], list[SyncedRisk]]:
    """For the page: likely OneDrive folders that are there now, the surest first, and what lies
    in a synced folder but should not."""
    out: dict[str, Found] = {}
    for found in _candidates():
        if found.path.is_absolute():
            out.setdefault(f"is it there {found.path}", found)
    questions: dict[str, Callable[[], Any]] = {k: f.path.is_dir for k, f in out.items()}
    answers = ask({**questions, **_risk_questions(settings)}, _ANSWER)
    return [f for k, f in out.items() if answers.get(k)], _risks(answers)


def _roots() -> Iterator[tuple[str, Path]]:
    """What the programs' own settings on this computer say, whatever the folders are called."""
    if SYSTEM == "Windows":
        for found in _candidates():
            yield ONEDRIVE, found.path
        info = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "Dropbox" / "info.json"
        nextcloud = Path(os.environ.get("APPDATA") or Path.home()) / "Nextcloud"
    else:
        for found in _linux_client():
            yield ONEDRIVE, found.path
        info = Path.home() / ".dropbox" / "info.json"
        nextcloud = _config_home() / "Nextcloud"
        if SYSTEM == "Darwin":
            nextcloud = Path.home() / "Library" / "Preferences" / "Nextcloud"
    with suppress(ValueError, AttributeError, TypeError, KeyError):
        for account in json.loads(_text(info)).values():
            yield "Dropbox", Path(account["path"])
    with suppress(OSError), (nextcloud / "nextcloud.cfg").open(encoding="utf-8") as fh:
        for line in fh:
            if match := re.search(r"localPath=(.+)", line):
                yield "Nextcloud", Path(match[1].strip())


def _mount_of(path: Path) -> _Mount | None:
    over = [m for m in _mounts() if path == m.path or m.path in path.parents]
    return max(over, key=lambda m: len(m.path.parts), default=None)


def _macs_own(path: Path) -> bool:
    """Where macOS itself puts the folders of these programs."""
    library = Path.home() / "Library"
    return any(library / n in path.parents for n in ("CloudStorage", "Mobile Documents"))


def service_of(path: Path) -> Service | None:
    """The program that seems to keep this folder in step, or None. ``path`` need not exist. Can
    block on a dead mount: use it through ``ask``."""
    ways = [path]
    with suppress(OSError, RuntimeError):
        ways.append(path.resolve())
    roots = [(service, root) for service, root in _roots() if root.is_absolute()]
    for way in ways:
        for service, root in roots:
            if way == root or root in way.parents:
                return Service(service, sure=True)
        if mount := _mount_of(way):
            known = mount.kind == "fuse.onedriver" or "onedrive" in mount.source.lower()
            return Service(ONEDRIVE if known else "rclone", sure=True)
    for service, root in roots:  # a root that is a link
        # not one on a mount: comparing would ask it, and it may hang although ``path`` is well
        if _mount_of(root) is None and is_inside(path, root):
            return Service(service, sure=True)
    for way in ways:
        for part in (way, *way.parents):
            for service, name in _NAMES:
                if name.match(part.name) or (_macs_own(part) and part.name.startswith(service)):
                    return Service(service, sure=_macs_own(way))
    return None


def mount_kind(folder: Path) -> str | None:
    """ "fuse.rclone", "fuse.onedriver" or None. onedriver fetches a whole file when it is opened,
    unless it has it already, and has no mark that says which ones it has."""
    mount = _mount_of(folder)
    return mount.kind if mount else None


def online_only(st: os.stat_result) -> bool:
    """Is only the name here, and the content still in the cloud? Opening it would fetch it all."""
    return bool(
        getattr(st, "st_file_attributes", 0) & _RECALLED or getattr(st, "st_flags", 0) & _DATALESS
    )


def _lies(service: Service) -> str:
    return "lies" if service.sure else "may lie"


def _seems(service: Service) -> str:
    if service.sure:
        return f"seems to lie in a folder that {service.name} keeps in step"
    return f"may lie in a folder that {service.name} keeps in step (only the name looks like it)"


def synced_data(settings: Settings) -> SyncedRisk | None:
    """Does the live data lie in a synced folder? The app never moves it: ``steps`` say how."""
    data = settings.local_data_dir
    if found := service_of(data):
        service = found.name
        fresh = Path.home() / "PersonalProductivityData"
        free = fresh != data and not fresh.exists() and service_of(fresh) is None
        place = str(fresh) if free else "a new folder that no sync program keeps in step"
        return SyncedRisk(
            f"Your data {_lies(found)} in a synced folder",
            service,
            data,
            f"Your data folder {data} {_seems(found)}. "
            "A sync program can upload a database while it changes, put an older state back or "
            "make a second one, and that damages it. It also uploads your data without encryption.",
            (
                "Make a backup (Settings, Backup & Data, “Back up now”), then stop Personal OS.",
                f"Pause {service}.",
                f"Copy (do not move) {data} to {place}.",
                "Write the new place into the app's .env file (or wherever you set it): "
                f"PPOS_LOCAL_DATA_DIR={fresh if free else '<the new folder>'}",
                "Start Personal OS, look whether everything is there, and run `ppos doctor`: "
                "this warning is gone.",
                f"Only then delete the old folder yourself and let {service} go on. It may keep "
                "deleted files and older versions for a while: empty those too.",
            ),
        )
    for name, what in (
        ("db", "database"),
        ("vault", "password vault"),
        ("vault-sync", "folder for the sync of the password vault"),
    ):
        path = data / name
        if path.is_symlink() and (found := service_of(path)):
            service = found.name
            return SyncedRisk(
                f"Your data {_lies(found)} in a synced folder",
                service,
                path,
                f"The {what} ({path}) is a link, and its target {_seems(found)}. A sync "
                "program can change files while the app writes them, and that damages them.",
                (
                    "Make a backup, then stop Personal OS.",
                    f"Pause {service}.",
                    f"Copy what {path} points to back to its place in {data}, instead of the link.",
                    "Start Personal OS and run `ppos doctor`: this warning is gone.",
                    "Only then delete the old folder yourself.",
                ),
            )
    return None


def synced_backups(settings: Settings) -> SyncedRisk | None:
    """Do the backups that are not encrypted lie in a synced folder of their own? (Inside the data
    folder they go with it: ``synced_data`` says so.)"""
    folder, data = settings.backups_dir, settings.local_data_dir
    within = folder == data or data in folder.parents
    found = service_of(folder)
    if found is None or (within and service_of(data)):
        return None
    service = found.name
    if within:
        change = f"Stop Personal OS and put a real folder in the place of the link {folder}."
    else:
        change = (
            "In the app's .env file (or wherever you set it), take PPOS_BACKUP_DIR away, then the "
            f"backups go to {data / 'backups'}; or name a folder there that no sync program keeps "
            "in step. Then start Personal OS again."
        )
    return SyncedRisk(
        f"Your daily backups {'lie' if found.sure else 'may lie'} in a synced folder",
        service,
        folder,
        f"The folder for your backups {folder} {_seems(found)}. "
        "The daily backups and the safety backups are not encrypted, so everything in them "
        f"that is not locked goes to {service} readable. If it belongs to your company, its rules "
        "count too.",
        (
            change,
            "Move the backups you want to keep into the new folder yourself, so that they stay "
            "in the list.",
            f"Delete the others there yourself. {service} may keep deleted files for a while: "
            "empty its recycle bin too.",
            f"For a copy at {service}, use “Copies in a second place”: those are always encrypted.",
        ),
    )


def _risk_questions(settings: Settings) -> dict[str, Callable[[], SyncedRisk | None]]:
    return {
        f"data {settings.local_data_dir}": lambda: synced_data(settings),
        f"backups {settings.backups_dir}": lambda: synced_backups(settings),
    }


def _risks(answers: dict[str, Any]) -> list[SyncedRisk]:
    return [r for r in answers.values() if isinstance(r, SyncedRisk)]


def synced_risks(settings: Settings) -> list[SyncedRisk]:
    return _risks(ask(_risk_questions(settings), _ANSWER))


def risk_lines(risk: SyncedRisk) -> list[str]:
    """For the terminal."""
    steps = [f"  {n}. {s}" for n, s in enumerate(risk.steps, 1)]
    return [risk.message, "Personal OS never moves anything there by itself. The way out:", *steps]
