"""Folders that a sync program keeps in step with a cloud: OneDrive as a place for copies, and a
warning when the data itself lies in such a folder (B-139).

Only looks at names, mounts and the settings files of those programs on this computer. No network,
no sign-in, and no file that holds a password is opened. It cannot see whether anything was
uploaded.
"""

from __future__ import annotations

import json
import os
import platform
import re
import threading
from collections.abc import Callable, Iterator
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import TypeVar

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
_ANSWER = 3.0  # seconds: a mount whose program died can block a file call for ever

# what the programs call their folders
_NAMES = (
    (ONEDRIVE, re.compile(r"^OneDrive($| ?- ?.+)", re.IGNORECASE)),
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


def _answers(work: Callable[[], T]) -> T | None:
    """None: no answer in time (the folder's program hangs), or an error."""
    done: list[T] = []

    def run() -> None:
        with suppress(OSError):
            done.append(work())

    thread = threading.Thread(target=run, daemon=True, name="ppos-synced-folder")
    thread.start()
    thread.join(_ANSWER)
    return done[0] if done else None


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
        yield Found(path, "a folder with that name")


def find_onedrive() -> list[Found]:
    """Likely OneDrive folders that are there now, the surest first."""
    out: dict[Path, Found] = {}
    for found in _candidates():
        if found.path in out or not found.path.is_absolute():
            continue
        if _answers(found.path.is_dir):
            out[found.path] = found
    return list(out.values())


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
    for line in re.findall(r"localPath=(.+)", _text(nextcloud / "nextcloud.cfg")):
        yield "Nextcloud", Path(line.strip())


def _mount_of(path: Path) -> _Mount | None:
    over = [m for m in _mounts() if path == m.path or m.path in path.parents]
    return max(over, key=lambda m: len(m.path.parts), default=None)


def service_of(path: Path) -> str | None:
    """The program that seems to keep this folder in step, or None. ``path`` need not exist."""
    ways = {path}
    with suppress(OSError, RuntimeError):
        ways.add(path.resolve())
    for way in ways:
        for service, root in _roots():
            if root.is_absolute() and (way == root or root in way.parents or is_inside(way, root)):
                return service
        for part in (way, *way.parents):
            for service, name in _NAMES:
                if name.match(part.name):
                    return service
        if mount := _mount_of(way):
            known = mount.kind == "fuse.onedriver" or "onedrive" in mount.source.lower()
            return ONEDRIVE if known else "rclone"
    return None


def read_means_download(folder: Path) -> bool:
    """onedriver fetches a whole file when it is opened, unless it has it already, and has no mark
    that says which ones it has."""
    mount = _mount_of(folder)
    return mount is not None and mount.kind == "fuse.onedriver"


def mount_kind(folder: Path) -> str | None:
    """ "fuse.rclone", "fuse.onedriver" or None."""
    mount = _mount_of(folder)
    return mount.kind if mount else None


def online_only(st: os.stat_result) -> bool:
    """Is only the name here, and the content still in the cloud? Opening it would fetch it all."""
    return bool(
        getattr(st, "st_file_attributes", 0) & _RECALLED or getattr(st, "st_flags", 0) & _DATALESS
    )


def synced_data(settings: Settings) -> SyncedRisk | None:
    """Does the live data lie in a synced folder? The app never moves it: ``steps`` say how."""
    data = settings.local_data_dir
    if service := service_of(data):
        fresh = Path.home() / "PersonalProductivityData"
        free = fresh != data and not fresh.exists() and service_of(fresh) is None
        place = str(fresh) if free else "a new folder that no sync program keeps in step"
        return SyncedRisk(
            "Your data lies in a synced folder",
            service,
            data,
            f"Your data folder {data} seems to lie in a folder that {service} keeps in step. "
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
        if path.is_symlink() and (service := service_of(path)):
            return SyncedRisk(
                "Your data lies in a synced folder",
                service,
                path,
                f"The {what} ({path}) is a link into a folder that {service} keeps in step. A sync "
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
    service = service_of(folder)
    if service is None or (within and service_of(data)):
        return None
    if within:
        change = f"Stop Personal OS and put a real folder in the place of the link {folder}."
    else:
        change = (
            "In the app's .env file (or wherever you set it), take PPOS_BACKUP_DIR away, then the "
            f"backups go to {data / 'backups'}; or name a folder there that no sync program keeps "
            "in step. Then start Personal OS again."
        )
    return SyncedRisk(
        "Your daily backups lie in a synced folder",
        service,
        folder,
        f"The folder for your backups {folder} seems to lie in a folder that {service} keeps in "
        "step. The daily backups and the safety backups are not encrypted, so everything in them "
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


def synced_risks(settings: Settings) -> list[SyncedRisk]:
    return [r for r in (synced_data(settings), synced_backups(settings)) if r]


def risk_lines(risk: SyncedRisk) -> list[str]:
    """For the terminal."""
    steps = [f"  {n}. {s}" for n, s in enumerate(risk.steps, 1)]
    return [risk.message, "Personal OS never moves anything there by itself. The way out:", *steps]
