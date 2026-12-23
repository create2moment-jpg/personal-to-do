"""Automatic encrypted copies in a second place: USB disk, network share, synced folder (B-084).

Off until the owner picks a folder and a passphrase. Then, once a day while the app runs, a
verified backup is made, encrypted and copied there. Reasons and limits: docs/adr/0008.

- **The passphrase is not stored.** This computer keeps a public key; the private half travels in
  every copy, wrapped by the passphrase (``backup_crypto``, format 3). So a copy and the
  passphrase are enough to restore on a new computer.
- **The app never waits for the folder.** Everything that touches it runs in one background
  thread; a missing disk or a share that hangs only shows in the status. What the pages show
  comes from a small file in the data folder.
- **A copy counts only after it was read back.** It is written under a ``.partial`` name, forced to
  the disk, read, decrypted and compared, then renamed.
- **Nothing in the folder is overwritten, and only own old copies are deleted**: right name, right
  id inside the file, beyond the limit the owner set, and only after a newer copy was verified.
"""

from __future__ import annotations

import base64
import errno
import hashlib
import json
import logging
import os
import re
import secrets
import shutil
import threading
from collections.abc import Callable
from contextlib import AbstractContextManager, nullcontext, suppress
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, TypeVar

from ppos.infrastructure.backup import (
    COPY_FILES,
    PARTIAL,
    BackupError,
    DamagedDatabaseError,
    _create_backup,
    _sync_dir,
    _write_journal,
    archive_is_good,
    explain_os_error,
    forget_cached,
    staging,
)
from ppos.infrastructure.backup_crypto import (
    COPY_BLOCK,
    BackupCryptoError,
    CopyKeys,
    check_passphrase,
    copy_is_good,
    copy_set_id,
    copy_size,
    create_copy_keys,
    open_copy_keys,
    write_copy,
)
from ppos.infrastructure.config import REPO_ROOT, Settings, is_inside
from ppos.infrastructure.synced_folders import (
    mount_kind,
    online_only,
    read_means_download,
    service_of,
)
from ppos.shared.errors import ConflictError, ValidationError

log = logging.getLogger("ppos.backup")
T = TypeVar("T")

EVERY = timedelta(hours=24)
RETRY = timedelta(minutes=15)
RETRY_MISSING = timedelta(minutes=5)  # a disk that was just plugged in is noticed soon
SLOW = timedelta(minutes=30)  # longer than this in one step: the folder probably hangs
FOLDER_TIMEOUT = 10.0
REMIND_DAYS = 7
MAX_REMIND_DAYS = 90
MAX_KEEP_COPIES = 1000
SPARE = 16 * 1024 * 1024
_NAME = re.compile(r"^ppos-copy-\d{8}T\d{12}Z-[0-9a-f]{8}\.tar\.gz\.enc$")

# what sync programs make of a copy when they think two computers wrote it: "...-LAPTOP.enc"
_CONFLICT = re.compile(r"^ppos-copy-\d{8}T\d{12}Z-[0-9a-f]{8}.*\.enc.*$")

_FULL = {errno.ENOSPC, getattr(errno, "EDQUOT", errno.ENOSPC)}
_NOT_ALLOWED = {errno.EACCES, errno.EPERM, errno.EROFS}
_NO_LINK = _NOT_ALLOWED | {
    getattr(errno, name)
    for name in ("ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK", "EINVAL", "EXDEV", "ENOTTY")
    if hasattr(errno, name)
}


class FolderMissingError(BackupError):
    """The folder is not there now (disk not plugged in, share not connected)."""


@dataclass(frozen=True)
class CopyConfig:
    enabled: bool
    folder: Path
    keep: int | None  # None: keep every copy
    remind_days: int
    keys: CopyKeys
    since: datetime  # set up, or folder or passphrase changed: the reminder counts from here

    @property
    def key_id(self) -> str:
        return hashlib.sha256(self.keys.block).hexdigest()[:16]


@dataclass(frozen=True)
class CopyFile:
    name: str
    size: int

    @property
    def at(self) -> str:
        return self.name[len("ppos-copy-") :].split("-", 1)[0]


def _checkpoint(step: str) -> None:
    """A boundary between two steps of a copy. Tests stop or break it here."""


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def _check_sum(data: dict[str, Any]) -> str:
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()


def _within(seconds: float, work: Callable[[], T]) -> T:
    """Run ``work`` in a thread and give up waiting after ``seconds`` (a dead network share can
    block a file call for minutes, and no request may wait for that)."""
    done: list[T] = []
    failed: list[BaseException] = []

    def run() -> None:
        try:
            done.append(work())
        except BaseException as exc:
            failed.append(exc)

    thread = threading.Thread(target=run, daemon=True, name="ppos-copy-folder")
    thread.start()
    thread.join(seconds)
    if failed:
        raise failed[0]
    if not done:
        raise ValidationError("That folder does not answer. Is the disk or network share working?")
    return done[0]


class BackupCopier:
    """``hold`` keeps a restore from swapping the data folder while the data is being read."""

    def __init__(
        self,
        settings: Settings,
        hold: Callable[[], AbstractContextManager[None]] = nullcontext,
        now: Callable[[], datetime] = _utc_now,
    ) -> None:
        self._settings = settings
        self._hold = hold
        self._now = now
        self._config_path, self._state_path = (settings.local_data_dir / f for f in COPY_FILES)
        self._changing = threading.Lock()  # one change of the set-up at a time
        self._running = threading.Lock()  # one copy at a time
        self._started: datetime | None = None
        self._step = ""
        self._step_since: datetime | None = None
        self._next_try: datetime | None = None

    # ------------------------------------------------------------------ what is stored
    def _config(self) -> CopyConfig | None:
        """None: never set up. Damaged: an error, never a silent "off"."""
        try:
            raw = self._config_path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return None
        except (OSError, ValueError) as exc:
            raise BackupError(_DAMAGED) from exc
        try:
            data = json.loads(raw)
            keys = CopyKeys(*(base64.b64decode(data[k]) for k in ("block", "public", "origin")))
            config = CopyConfig(
                enabled=data["enabled"] is True,
                folder=Path(data["folder"]),
                keep=None if data["keep"] is None else max(1, int(data["keep"])),
                remind_days=max(1, min(int(data["remind_days"]), MAX_REMIND_DAYS)),
                keys=keys,
                since=datetime.fromisoformat(data["since"]),
            )
            if data.pop("check") != _check_sum(data) or len(keys.block) != COPY_BLOCK:
                raise ValueError("the settings do not match their check sum")
            if config.since.tzinfo is None:
                raise ValueError("no time zone")
        except (ValueError, KeyError, TypeError, OverflowError) as exc:
            raise BackupError(_DAMAGED) from exc
        return config

    def _save_config(self, c: CopyConfig) -> None:
        self._config_path.parent.mkdir(parents=True, exist_ok=True)
        data = {
            "version": 1,
            "enabled": c.enabled,
            "folder": str(c.folder),
            "keep": c.keep,
            "remind_days": c.remind_days,
            "since": c.since.isoformat(),
            "block": _b64(c.keys.block),
            "public": _b64(c.keys.public),
            "origin": _b64(c.keys.origin),
        }
        # damage must be noticed now, not at the restore, and must never lower the limit
        _write_journal(self._config_path, {**data, "check": _check_sum(data)})

    def _state(self) -> dict[str, Any]:
        """What the last run found. Damaged or missing: as if no copy had been made yet."""
        try:
            data = json.loads(self._state_path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def _save_state(self, state: dict[str, Any]) -> None:
        # not while a restore swaps the folder; if it cannot be stored, the copy is just made again
        try:
            with self._hold():
                if state != self._state():
                    _write_journal(self._state_path, state)
        except (OSError, BackupError, ConflictError):
            log.warning("the state of the second copy could not be saved", exc_info=True)

    def _last(self, config: CopyConfig, state: dict[str, Any]) -> tuple[datetime, dict[str, Any]]:
        """The last good copy in this folder with these keys; raises LookupError without one."""
        last = state.get("last")
        if (
            not isinstance(last, dict)
            or last.get("folder") != str(config.folder)
            or last.get("key") != config.key_id
        ):
            raise LookupError
        try:
            at = datetime.fromisoformat(last["at"])
            if at.tzinfo is None:
                raise ValueError
            return at, {"at": last["at"], "name": str(last["name"]), "size": int(last["size"])}
        except (KeyError, TypeError, ValueError) as exc:
            raise LookupError from exc

    # ------------------------------------------------------------------ what is shown
    def status(self) -> dict[str, Any]:
        """Never touches the second folder: it may be a share that hangs."""
        running = self._started is not None
        try:
            config = self._config()
        except BackupError as exc:
            return {
                **_OFF, "configured": True, "enabled": True, "damaged": True, "running": running,
                "problem": str(exc), "reminder": str(exc),
            }  # fmt: skip
        if config is None:
            return {**_OFF, "running": running}
        state = self._state()
        same_folder = state.get("folder") == str(config.folder)
        try:
            at, last = self._last(config, state)
        except LookupError:
            at, last = None, None
        found = state if same_folder else {}
        problem = found.get("problem")
        since = self._step_since
        if running and since is not None and self._now() - since > SLOW:
            problem = (
                "One step of the copy has been running for a long time. The folder may not be "
                "answering."
            )
        out = {
            "configured": True,
            "enabled": config.enabled,
            "damaged": False,
            "folder": str(config.folder),
            "keep": config.keep,
            "remind_days": config.remind_days,
            "running": running,
            "last": last,
            "copies": int(found.get("copies") or 0),
            "used": int(found.get("used") or 0),
            "free": found.get("free"),
            "same_disk": bool(found.get("same_disk")),
            "problem": problem if config.enabled else None,
            "warning": found.get("warning"),
            "service": found.get("service"),
            "reminder": None,
        }
        waited = self._now() - (at or config.since)
        if config.enabled and waited > timedelta(days=config.remind_days):
            days = waited.days
            overdue = (
                f"The last good copy of your data in the second place is {days} days old."
                if at
                else f"There is no copy with the new passphrase yet, after {days} days."
                if out["copies"]
                else f"There is still no copy of your data in the second place, after {days} days."
            )
            out["reminder"] = f"{overdue} {problem}" if problem else overdue
        return out

    # ------------------------------------------------------------------ setting it up
    def _check_folder(self, text: str, create: bool = False) -> Path:
        text = text.strip()
        if not text or "\0" in text:
            raise ValidationError("Enter the folder for the copies")
        folder = Path(text).expanduser()
        if not folder.is_absolute():
            raise ValidationError("Enter the full path of the folder, for example /media/me/USB")
        folder = folder.resolve()
        data = self._settings.local_data_dir.resolve()
        if is_inside(folder, data) or folder == self._settings.backups_dir.resolve():
            raise ValidationError(
                "That folder is where the first backups already are. Pick another place, best on "
                "another disk."
            )
        if is_inside(folder, REPO_ROOT):
            raise ValidationError("That folder belongs to the program. Pick one of your own.")
        if create and not folder.exists() and folder.parent.is_dir():
            try:
                folder.mkdir(mode=0o700)
            except OSError as exc:
                raise ValidationError(_explain(exc)) from exc
        if not folder.is_dir():
            raise ValidationError(
                "That folder does not exist. Is the disk connected? Create the folder first if it "
                "is new."
            )
        return folder

    def _claim(self, folder: Path, keys: CopyKeys) -> None:
        """Leave the note that marks the folder. Without it the app does not write: an empty
        mount point (disk not plugged in) looks just like a folder, on the wrong disk."""
        note = _note_path(folder, keys)
        try:
            fd = os.open(note, os.O_WRONLY | os.O_CREAT | os.O_EXCL | _NOFOLLOW, 0o600)
        except FileExistsError:
            if note.is_file() and not note.is_symlink():
                return
            raise ValidationError(f"“{note.name}” in that folder is in the way") from None
        except OSError as exc:
            raise ValidationError(_explain(exc)) from exc
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(_NOTE)

    def set_up(self, folder: str, passphrase: str, *, create: bool = False) -> None:
        """Switch on, or start again with another folder or passphrase. Copies made before keep
        needing the passphrase they were made with. ``create``: make the last folder if new."""
        check_passphrase(passphrase)
        with self._changing:
            target = _within(FOLDER_TIMEOUT, lambda: self._check_folder(folder, create))
            try:
                before = self._config()
            except BackupError:
                before = None  # damaged: a new id, so the older copies are left alone for ever
            set_id = before.keys.set_id if before else secrets.token_bytes(16)
            keys = create_copy_keys(passphrase, set_id)
            _within(FOLDER_TIMEOUT, lambda: self._claim(target, keys))
            self._save_config(
                CopyConfig(
                    enabled=True,
                    folder=target,
                    keep=before.keep if before else None,
                    remind_days=before.remind_days if before else REMIND_DAYS,
                    keys=keys,
                    since=self._now(),
                )
            )
        self._next_try = None

    def _require(self) -> CopyConfig:
        config = self._config()
        if config is None:
            raise ValidationError("Choose a folder and a passphrase first")
        return config

    def change(
        self,
        *,
        enabled: bool,
        folder: str,
        keep: int | None,
        remind_days: int,
        confirm_delete: bool = False,
        create: bool = False,
    ) -> None:
        if keep is not None and not 1 <= keep <= MAX_KEEP_COPIES:
            raise ValidationError(f"keep between 1 and {MAX_KEEP_COPIES} copies, or all")
        if not 1 <= remind_days <= MAX_REMIND_DAYS:
            raise ValidationError(f"remind after 1 to {MAX_REMIND_DAYS} days")
        with self._changing:
            old = self._require()
            target, since = old.folder, old.since
            if folder.strip() != str(old.folder):
                target = _within(FOLDER_TIMEOUT, lambda: self._check_folder(folder, create))
                _within(FOLDER_TIMEOUT, lambda: self._claim(target, old.keys))
            if target != old.folder or (enabled and not old.enabled):
                since = self._now()
            lower = keep is not None and (old.keep is None or keep < old.keep)
            state = self._state()
            there = int(state.get("copies") or 0) if state.get("folder") == str(target) else 0
            if lower and keep is not None and there + 1 > keep and not confirm_delete:
                n = there + 1 - keep
                raise ConflictError(
                    f"After the next good copy, the {n} oldest cop{'y' if n == 1 else 'ies'} in "
                    "that folder will be deleted. Confirm to continue."
                )
            self._save_config(CopyConfig(enabled, target, keep, remind_days, old.keys, since))
        self._next_try = None

    def passphrase_opens(self, passphrase: str) -> bool:
        """Would this passphrase open the copies? (For whoever is no longer sure.)"""
        try:
            open_copy_keys(self._require().keys.block, passphrase)
            return True
        except BackupCryptoError:
            return False

    # ------------------------------------------------------------------ running
    def _due(self, config: CopyConfig) -> bool:
        try:
            at, _ = self._last(config, self._state())
        except LookupError:
            return True
        now = self._now()
        return now - at >= EVERY or at > now + timedelta(minutes=5)  # or the clock was wrong

    def tick(self) -> None:
        """Called every few seconds while a page is open. Starts a due copy; never waits, never
        raises."""
        try:
            if self._started is not None:
                return
            pause = self._next_try - self._now() if self._next_try else timedelta(0)
            if timedelta(0) < pause <= RETRY:  # longer: the clock was wrong and is right again
                return
            config = self._config()
            if config is not None and config.enabled and self._due(config):
                self.start()
        except Exception:
            log.warning("the second copy could not be started", exc_info=True)
            self._next_try = self._now() + RETRY

    def start(self) -> bool:
        """Start a copy in the background; False when one is running already."""
        if not self._require().enabled:
            raise ValidationError("Copies to a second place are switched off")
        if not self._running.acquire(blocking=False):
            return False
        self._at("looking")
        self._started = self._now()

        def work() -> None:
            try:
                self._run()
            finally:
                self._started = None
                self._running.release()

        try:
            threading.Thread(target=work, daemon=True, name="ppos-copy").start()
        except RuntimeError:  # no more threads
            self._started = None
            self._running.release()
            raise
        return True

    def run_now(self) -> None:
        """The same, in this thread (tests)."""
        with self._running:
            self._run()

    def _at(self, step: str) -> None:
        self._step, self._step_since = step, self._now()

    def _run(self) -> None:
        """One attempt. Whatever goes wrong becomes a sentence in the status."""
        state = self._state()
        self._at("preparing")
        try:
            config = self._require()
            if state.get("folder") != str(config.folder):
                keep = {"last": state.get("last"), "leftovers": state.get("leftovers")}
                state = {**keep, "folder": str(config.folder)}
            self._copy(config, state)
            state["problem"] = None
            self._next_try = None
        except Exception as exc:
            missing = isinstance(exc, FolderMissingError)
            self._next_try = self._now() + (RETRY_MISSING if missing else RETRY)
            if isinstance(exc, OSError):
                here = self._step == "preparing"
                what = "the temporary files for the copy, on this computer"
                message = explain_os_error(exc, what) if here else _explain(exc)
                if not here:
                    message += _hint(exc, state)
            elif isinstance(exc, BackupError | BackupCryptoError | ValidationError):
                message = str(exc)
            else:
                message = f"The copy failed ({type(exc).__name__}: {exc})."
            state["problem"] = message
            if not missing:
                log.warning("the copy to the second place failed", exc_info=True)
        self._save_state(state)

    def _copy(self, config: CopyConfig, state: dict[str, Any]) -> None:
        folder, keys = config.folder, config.keys
        self._at("looking")
        state["service"] = service = service_of(folder)
        state["mount"] = mount_kind(folder)
        if not folder.is_dir():
            raise FolderMissingError(
                f"The {service} folder is not there. Is {service} running and signed in on this "
                "computer, or was the folder renamed? The copy is made by itself when it is back."
                if service
                else "The folder is not there. Connect the disk or network share; the copy is then "
                "made by itself."
            )
        note = _note_path(folder, keys)
        if note.is_symlink() or not note.is_file():
            raise FolderMissingError(
                "The folder is there, but without the note this app left in it: probably "
                + (f"{service} is not running or not signed in. " if service else _NO_DISK)
                + "If this really is the right folder, choose it again."
            )
        self._clean_leftovers(folder, state)
        state["same_disk"] = folder.stat().st_dev == self._settings.local_data_dir.stat().st_dev

        self._at("preparing")
        with staging(self._settings, "copy") as tmp:
            try:
                with self._hold():
                    plain = _create_backup(self._settings, "copy", tmp, damaged="refuse").path
            except DamagedDatabaseError as exc:
                raise BackupError(_DAMAGED_DATABASE) from exc
            _checkpoint("archive")
            if not archive_is_good(plain):
                raise BackupError("The backup to copy did not pass its own check; trying again.")
            self._at("writing")
            copy = self._write(plain, folder, keys, state)

        state["last"] = {
            "at": self._now().isoformat(),
            "name": copy.name,
            "size": copy.size,
            "folder": str(folder),
            "key": config.key_id,
        }
        self._save_state(state)
        _checkpoint("recorded")
        try:
            self._tidy(copy, state)
        except (OSError, BackupError, ValidationError) as exc:  # the copy itself is good
            log.warning("the folder of the second copy could not be listed", exc_info=True)
            state["warning"] = f"The copy is good, but the folder could not be listed: {exc}"

    def _write(self, plain: Path, folder: Path, keys: CopyKeys, state: dict[str, Any]) -> CopyFile:
        size = copy_size(plain.stat().st_size)
        usage = shutil.disk_usage(folder)
        if usage.total and usage.free < size + SPARE:
            raise OSError(errno.ENOSPC, "not enough space")
        stamp = self._now().strftime("%Y%m%dT%H%M%S%fZ")
        final = folder / f"ppos-copy-{stamp}-{secrets.token_hex(4)}.tar.gz.enc"
        partial = final.with_name(final.name + PARTIAL)
        # on record before it exists: after a crash, exactly this file is removed
        mine = {"folder": str(folder), "name": partial.name}
        state["leftovers"] = [*_leftovers(state), mine]
        self._save_state(state)
        flags = os.O_RDWR | os.O_CREAT | os.O_EXCL | _NOFOLLOW | getattr(os, "O_BINARY", 0)
        fd = os.open(partial, flags, 0o600)
        try:
            with os.fdopen(fd, "wb") as fout:
                _checkpoint("created")
                sealed = write_copy(plain, fout, keys)
                fout.flush()
                _fsync(fout.fileno())
                forget_cached(fout.fileno())
            self._at("checking")
            _checkpoint("written")
            if online_only(partial.stat()):  # reading it would fetch all of it again
                raise BackupError(
                    "The sync program took the copy off this computer before it could be checked, "
                    "so it does not count. Set the folder to be kept on this computer."
                )
            with partial.open("rb") as fin:
                if not copy_is_good(fin, sealed):
                    raise BackupError(
                        "The copy was not the same when it was read back, so it was thrown away. "
                        "The disk may be failing."
                    )
            self._at("finishing")
            _checkpoint("verified")
            _publish(partial, final)
            _sync_dir(folder)
            _checkpoint("published")
        except BaseException:
            with suppress(OSError):
                partial.unlink(missing_ok=True)
            raise
        state["leftovers"] = [x for x in _leftovers(state) if x != mine]
        return CopyFile(final.name, size)

    def _clean_leftovers(self, folder: Path, state: dict[str, Any]) -> None:
        """Remove the unfinished files that crashes left, by the names noted before writing."""
        rest = []
        for item in _leftovers(state):
            name = item["name"]
            if item["folder"] != str(folder):
                rest.append(item)
                continue
            if name.endswith(PARTIAL) and _NAME.match(name[: -len(PARTIAL)]):
                (folder / name).unlink(missing_ok=True)
        state["leftovers"] = rest

    def _tidy(self, newest: CopyFile, state: dict[str, Any]) -> None:
        """Measure what is there and delete own copies beyond the limit, if one is set."""
        config = self._require()  # as it is now: the limit may have been changed meanwhile
        folder = Path(state["folder"])
        copies, away, conflicts = own_copies(
            folder, config.keys.set_id, newest, sealed=read_means_download(folder)
        )
        notes = []
        if away:
            notes.append(
                f"{_files(away)} there {'is' if away == 1 else 'are'} only online: not looked "
                "into, because that would download everything. They do not count for the limit "
                "and are not deleted."
            )
        if conflicts:
            notes.append(
                f"{_files(conflicts)} there {'looks' if conflicts == 1 else 'look'} like a second "
                "version made by a sync program. It is a copy like the others and can be restored; "
                "the app does not count or delete it."
            )
        if config.keep is not None and config.folder == folder:
            # A copy from "the future" was made while the clock was wrong. It takes no place of a
            # real one, and nobody knows how old it is, so it stays until its date has come.
            soon = (self._now() + timedelta(minutes=5)).strftime("%Y%m%dT%H%M%S%fZ")
            older = [c for c in copies if c.name != newest.name and c.at <= soon]
            for old in older[config.keep - 1 :]:
                try:
                    (folder / old.name).unlink(missing_ok=True)
                    copies.remove(old)
                except OSError as exc:
                    log.warning("an old copy could not be deleted", exc_info=True)
                    notes.append(f"An old copy could not be deleted: {exc.strerror or exc}.")
        state["warning"] = " ".join(notes) or None
        state["copies"] = len(copies)
        state["used"] = sum(c.size for c in copies)
        state["free"] = shutil.disk_usage(folder).free


_DAMAGED = (
    "The settings for the copies in a second place are damaged, so no copies are being made. "
    "Set it up again. Copies made so far are fine and open with their passphrase."
)
_DAMAGED_DATABASE = (
    "The database on this computer is damaged, so no copy was made. Older copies were kept."
)
_OFF: dict[str, Any] = {
    "configured": False,
    "enabled": False,
    "damaged": False,
    "folder": "",
    "keep": None,
    "remind_days": REMIND_DAYS,
    "running": False,
    "last": None,
    "copies": 0,
    "used": 0,
    "free": None,
    "same_disk": False,
    "problem": None,
    "warning": None,
    "service": None,
    "reminder": None,
}
_NO_DISK = "the disk is not connected. "
_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)
_NOTE = """Personal OS keeps encrypted copies of your data in this folder (ppos-copy-...enc).

To restore, also on a new computer, you need one of these files and your passphrase:
  1. Install Personal OS.
  2. Open Settings, Backup & Data, "Restore from a file..." and pick the newest file.
     Or, in a terminal: ppos restore <file>   (needed for files above 2 GB)

Without the passphrase nobody can open the copies, not even you.
Leave this note here: the app looks for it, to be sure that the right disk is connected.
"""


def _note_path(folder: Path, keys: CopyKeys) -> Path:
    return folder / f"personal-os-copies-{keys.set_id.hex()[:12]}.txt"


def _leftovers(state: dict[str, Any]) -> list[dict[str, str]]:
    items = state.get("leftovers")
    return [
        {"folder": str(x["folder"]), "name": str(x["name"])}
        for x in (items if isinstance(items, list) else [])
        if isinstance(x, dict) and "folder" in x and "name" in x
    ]


def own_copies(
    folder: Path, set_id: bytes, newest: CopyFile, *, sealed: bool = False
) -> tuple[list[CopyFile], int, int]:
    """This set-up's finished copies, newest first: by name AND by the id inside the file, so a
    renamed copy, another computer's copies and everything else are never counted or deleted.
    Then how many files are only online (``sealed``: all but the newest count as that): opening
    one would download it, so nobody knows whose they are. Then the conflict copies."""
    found, away, conflicts = [], 0, 0
    for entry in os.scandir(folder):
        if not entry.is_file(follow_symlinks=False):
            continue
        if not _NAME.match(entry.name):
            conflicts += bool(_CONFLICT.match(entry.name) and not entry.name.endswith(PARTIAL))
            continue
        with suppress(OSError):
            if entry.name == newest.name:  # this run wrote and checked it
                found.append(newest)
            elif sealed or online_only(entry.stat()):
                away += 1
            else:
                with Path(entry.path).open("rb") as fh:
                    if copy_set_id(fh) == set_id:
                        found.append(CopyFile(entry.name, entry.stat().st_size))
    return sorted(found, key=lambda c: (c.at, c.name), reverse=True), away, conflicts


def _files(n: int) -> str:
    return f"{n} file{'' if n == 1 else 's'}"


def _publish(partial: Path, final: Path) -> None:
    """Give the finished file its name without ever replacing another file."""
    try:
        os.link(partial, final)  # fails if the name exists; a plain rename would replace it
    except FileExistsError:
        raise BackupError("a file with the copy's name is already there; trying again") from None
    except OSError as exc:
        if exc.errno not in _NO_LINK:
            raise
        # no hard links (FAT, exFAT, many shares): the name holds the time and a random part
        if os.path.lexists(final):
            raise BackupError(
                "a file with the copy's name is already there; trying again"
            ) from None
        partial.rename(final)
        return
    partial.unlink()


def _fsync(fd: int) -> None:
    try:
        os.fsync(fd)
    except OSError as exc:
        if exc.errno not in (errno.EINVAL, getattr(errno, "ENOTSUP", errno.EINVAL)):
            raise  # those two: this file system cannot; reading it back still has to succeed


def _hint(exc: OSError, state: dict[str, Any]) -> str:
    """What else it can be in a folder of a sync program."""
    service = state.get("service")
    mount = state.get("mount")
    if mount == "fuse.rclone" and (exc.errno in _NOT_ALLOWED or exc.errno == errno.EINVAL):
        return " For a folder shown by rclone, start rclone with --vfs-cache-mode writes."
    if mount == "fuse.onedriver" and exc.errno == errno.EROFS:
        return " onedriver takes no files while the computer is offline."
    if service and exc.errno in _FULL:
        return f" It can also be your space at {service} that is used up."
    return ""


def _explain(exc: OSError) -> str:
    """What went wrong in the second folder, and what to do about it."""
    if exc.errno in _FULL:
        return (
            "There is not enough space in the folder for another copy. Delete old copies in the "
            "folder yourself, or use a bigger disk."
        )
    if exc.errno in _NOT_ALLOWED:
        return "Personal OS is not allowed to write in that folder (no permission, or read-only)."
    if exc.errno == errno.EFBIG:
        return "The copy is too big for the format of that disk (FAT32 allows 4 GB for one file)."
    return (
        f"The folder stopped answering, or the disk was removed ({exc.strerror or exc}). The copy "
        "is tried again by itself."
    )
