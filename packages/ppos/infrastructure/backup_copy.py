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
- **Nothing in the folder is overwritten, and only own old copies are deleted**: right name (it says
  which computer), right id inside the file, beyond the limit the owner set, and only after a newer
  copy was verified. In a synced folder at the earliest in the next run, and at least three stay.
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
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, BinaryIO, TypeVar, cast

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
    Service,
    ask,
    mount_kind,
    online_only,
    service_of,
)
from ppos.infrastructure.this_computer import computer_tag, id_file, why_no_id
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
SYNCED_KEEP = 3  # the least in a synced folder: the newest ones may not have left this computer
PROBE = 60.0  # seconds for the first look at the folder: a sleeping disk needs some
ONEDRIVER = "fuse.onedriver"
# the time, the computer (older copies have none), and a random part
_NAME = re.compile(r"^ppos-copy-\d{8}T\d{12}Z-(?:([0-9a-f]{8})-)?[0-9a-f]{8}\.tar\.gz\.enc$")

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
                "answering. If it stays like this, restart the app: that ends the copy, and a new "
                "one starts by itself."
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
            "service_sure": bool(found.get("service_sure")),
            "keep_min": SYNCED_KEEP if found.get("service") else 1,
            "keep_note": None,
            "reminder": None,
        }
        if config.keep is not None and out["service"] and config.keep < SYNCED_KEEP:
            out["keep_note"] = (
                f"Your limit of {config.keep} counts as {SYNCED_KEEP} here, because the newest "
                f"copy may not have reached {out['service']} yet."
            )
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
            if keep is not None and keep < SYNCED_KEEP and keep != old.keep:
                look = ask({f"service {target}": lambda: service_of(target)}, FOLDER_TIMEOUT)
                if look.get(f"service {target}"):
                    raise ValidationError(
                        f"In a folder of a sync program at least {SYNCED_KEEP} copies are kept: "
                        "the newest one may not have left this computer yet"
                    )
            lower = keep is not None and (old.keep is None or keep < old.keep)
            state = self._state()
            there = int(state.get("copies") or 0) if state.get("folder") == str(target) else 0
            if lower and keep is not None and there + 1 > keep and not confirm_delete:
                n = there + 1 - keep
                when = (
                    "With the next copies" if state.get("service") else "After the next good copy"
                )
                raise ConflictError(
                    f"{when}, the {n} oldest cop{'y' if n == 1 else 'ies'} in "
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

        def look() -> tuple[Service | None, str | None, bool]:
            return service_of(folder), mount_kind(folder), folder.is_dir()

        answer = ask({f"copies {folder}": look}, PROBE).get(f"copies {folder}")
        if answer is None:
            raise FolderMissingError(
                "The folder does not answer. Is the disk or network share working, or the program "
                "that shows the folder? The copy is tried again by itself."
            )
        found, state["mount"], there = answer
        state["service"] = service = found.name if found else None
        state["service_sure"] = found is not None and found.sure
        if not there:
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

        notes: list[str] = []
        if service:
            try:
                self._tidy_synced(folder, state, notes)
            except (OSError, BackupError, ValidationError):  # older copies stay, that is all
                log.warning("old copies could not be looked through", exc_info=True)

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
            self._tidy(state, notes)
        except (OSError, BackupError, ValidationError) as exc:  # the copy itself is good
            log.warning("the folder of the second copy could not be listed", exc_info=True)
            state["warning"] = f"The copy is good, but the folder could not be listed: {exc}"

    def _write(self, plain: Path, folder: Path, keys: CopyKeys, state: dict[str, Any]) -> CopyFile:
        size = copy_size(plain.stat().st_size)
        usage = shutil.disk_usage(folder)
        if usage.total and usage.free < size + SPARE:
            raise OSError(errno.ENOSPC, "not enough space")
        stamp = self._now().strftime("%Y%m%dT%H%M%S%fZ")
        tag = computer_tag(keys.set_id)
        mark = f"{tag}-" if tag else ""
        final = folder / f"ppos-copy-{stamp}-{mark}{secrets.token_hex(4)}.tar.gz.enc"
        partial = final.with_name(_partial(final.name, bool(state.get("service"))))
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
            with partial.open("rb") as fh:
                fin = _Hashing(fh)
                if not copy_is_good(cast(BinaryIO, fin), sealed) or fin.read(1):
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
        digest = fin.digest.hexdigest()
        state["newest"] = {"folder": str(folder), "name": final.name, "sha256": digest}
        return CopyFile(final.name, size)

    def _clean_leftovers(self, folder: Path, state: dict[str, Any]) -> None:
        """Remove the unfinished files that crashes left, by the names noted before writing."""
        rest = []
        for item in _leftovers(state):
            name = item["name"]
            if item["folder"] != str(folder):
                rest.append(item)
                continue
            whole = name[: -len(PARTIAL)] if name.endswith(PARTIAL) else name[1 : -len(_TMP)]
            if _NAME.match(whole) and name in (_partial(whole, False), _partial(whole, True)):
                (folder / name).unlink(missing_ok=True)
        state["leftovers"] = rest

    def _limit(self, folder: Path, synced: bool) -> tuple[int | None, bytes]:
        """How many copies stay, as it is set now (it may have been changed meanwhile)."""
        config = self._require()
        keep = config.keep if config.folder == folder else None
        return max(keep, SYNCED_KEEP) if keep and synced else keep, config.keys.set_id

    def _find(self, state: dict[str, Any], keep: int | None, set_id: bytes, synced: bool) -> Folder:
        """What is in the folder. Only with a limit are own copies opened, for the id inside, and
        each one once: what was read is remembered by name, size and time.

        Copies without a computer's mark: elsewhere the id inside is enough to be own, as before
        there were marks. A synced folder reaches other computers, so there it is not."""
        tag, before = computer_tag(set_id), state.get("seen")
        there = Folder(why_no_id() if tag is None else None, synced)
        seen: dict[str, Any] = {}
        look_inside = keep is not None and state.get("mount") != ONEDRIVER
        for entry in os.scandir(state["folder"]):
            if not entry.is_file(follow_symlinks=False):
                continue
            name = _NAME.match(entry.name)
            if name is None:
                there.conflicts += bool(_CONFLICT.match(entry.name)) and not _unfinished(entry.name)
                continue
            if name[1] is None and synced:
                there.unmarked += 1
                continue
            if name[1] is not None and name[1] != tag:
                there.others += 1
                continue
            with suppress(OSError):
                st = entry.stat()
                if look_inside or name[1] is None:
                    if online_only(st):
                        there.away += 1
                        continue
                    was = before.get(entry.name) if isinstance(before, dict) else None
                    now = [st.st_size, st.st_mtime_ns]
                    if not isinstance(was, list) or was[:2] != now:
                        was = [*now, _is_ours(Path(entry.path), set_id)]
                    seen[entry.name] = was
                    if was[2] is not True:
                        continue
                there.own.append(CopyFile(entry.name, st.st_size))
        there.own.sort(key=lambda c: (c.at, c.name), reverse=True)
        state["seen"] = seen
        return there

    def _delete_old(
        self, folder: Path, own: list[CopyFile], keep: int, set_id: bytes, notes: list[str]
    ) -> None:
        """All but the first ``keep`` of ``own``, newest first. Each is opened once more before
        it goes: the right name is not enough."""
        for old in self._real(own)[keep:]:
            path = folder / old.name
            try:
                if online_only(path.lstat()) or not _is_ours(path, set_id):
                    continue
                path.unlink(missing_ok=True)
                own.remove(old)
            except FileNotFoundError:
                own.remove(old)
            except OSError as exc:
                log.warning("an old copy could not be deleted", exc_info=True)
                notes.append(f"An old copy could not be deleted: {exc.strerror or exc}.")

    def _real(self, own: list[CopyFile]) -> list[CopyFile]:
        # A copy from "the future" was made while the clock was wrong. It takes no place of a
        # real one, and nobody knows how old it is, so it stays until its date has come.
        soon = (self._now() + timedelta(minutes=5)).strftime("%Y%m%dT%H%M%S%fZ")
        return [c for c in own if c.at <= soon]

    def _tidy_synced(self, folder: Path, state: dict[str, Any], notes: list[str]) -> None:
        """In a synced folder old copies go before a new one is written, not after it: the new one
        may not have left this computer yet. And only when the newest is still what was written."""
        keep, set_id = self._limit(folder, synced=True)
        if keep is None or state.get("mount") == ONEDRIVER:
            return
        known = state.get("seen") or {}
        there = self._find(state, keep, set_id, synced=True)
        real = self._real(there.own)
        if len(real) <= keep:
            return
        newest = state.get("newest")
        if not isinstance(newest, dict) or newest.get("folder") != str(folder):
            return  # not written by this version: from the next copy on it is known
        if real[0].at > str(newest.get("name"))[len("ppos-copy-") :] and real[0].name not in known:
            notes.append(
                "Another computer with the same id seems to write into this folder, so no older "
                f"copy was deleted: on one of the two, delete the file {id_file()}, and its next "
                "copy makes a new id."
            )
        elif newest.get("name") != real[0].name:
            notes.append(
                "The copy made last is not the newest one here (deleted, only online, or the clock "
                "was changed), so no older one was deleted."
            )
        elif _sha256(folder / real[0].name) != newest.get("sha256"):
            notes.append(
                f"The newest copy, {real[0].name}, is no longer what was written, so no older one "
                "was deleted."
            )
        else:
            self._delete_old(folder, there.own, keep, set_id, notes)

    def _tidy(self, state: dict[str, Any], notes: list[str]) -> None:
        """Measure what is there. Not in a synced folder: delete own copies beyond the limit."""
        folder, synced = Path(state["folder"]), bool(state.get("service"))
        keep, set_id = self._limit(folder, synced)
        there = self._find(state, keep, set_id, synced)
        newest = state["newest"]["name"]
        # When a folder no longer looks synced, that may be a mistake of one moment (a settings
        # file that could not be read). So the first run that sees it deletes nothing yet.
        was_synced, state["was_synced"] = state.get("was_synced"), synced
        if keep is not None and not synced and not was_synced:
            first = [c for c in there.own if c.name == newest]
            rest = [c for c in there.own if c.name != newest]
            self._delete_old(folder, first + rest, keep, set_id, notes)
            there = self._find(state, keep, set_id, synced)
        state["warning"] = " ".join([*notes, *there.notes(keep, state.get("mount"))]) or None
        state["copies"] = len(there.own)
        state["used"] = sum(c.size for c in there.own)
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
    "service_sure": False,
    "keep_min": 1,
    "keep_note": None,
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


_TMP = ".tmp"


def _partial(name: str, synced: bool) -> str:
    """The name while it is written. In a synced folder one that the programs leave out: the
    lists of the Linux client (``~*``, ``*.tmp``) and of Nextcloud (``~*.tmp``) have it."""
    return f"~{name}{_TMP}" if synced else name + PARTIAL


def _note_path(folder: Path, keys: CopyKeys) -> Path:
    return folder / f"personal-os-copies-{keys.set_id.hex()[:12]}.txt"


def _leftovers(state: dict[str, Any]) -> list[dict[str, str]]:
    items = state.get("leftovers")
    return [
        {"folder": str(x["folder"]), "name": str(x["name"])}
        for x in (items if isinstance(items, list) else [])
        if isinstance(x, dict) and "folder" in x and "name" in x
    ]


@dataclass
class Folder:
    """The finished copies in the folder. ``own``: made by this set-up on this computer, by name
    and (with a limit) by the id inside, newest first. Nothing else is ever counted or deleted."""

    no_id: str | None  # why this computer has none
    synced: bool
    own: list[CopyFile] = field(default_factory=list)
    others: int = 0  # made on another computer
    unmarked: int = 0  # in a synced folder: the name does not say where
    away: int = 0  # only online: opening one would download it
    conflicts: int = 0

    def notes(self, keep: int | None, mount: str | None) -> list[str]:
        out = []
        if keep is not None and mount == ONEDRIVER:
            out.append(
                "Your limit does nothing here: onedriver downloads every file that is looked "
                "into, so no old copy is deleted. Delete them yourself."
            )
        if self.others:
            out.append(
                f"{_files(self.others)} there {_are(self.others)} from another computer, or from "
                "this one before its id was lost: not counted and not deleted."
            )
        if self.no_id:
            until = "Until then no copy here" if self.synced else "Until then no copy with an id"
            out.append(f"{self.no_id} {until} is counted or deleted.")
        elif self.unmarked:
            out.append(
                f"{_files(self.unmarked)} there {_are(self.unmarked)} from an earlier version, "
                "which did not note the computer. The app does not count or delete "
                f"{'it' if self.unmarked == 1 else 'them'}; delete what you no longer need "
                "yourself."
            )
        if self.away:
            out.append(
                f"{_files(self.away)} there {_are(self.away)} only online: not looked into, "
                "because that would download everything. They do not count for the limit and are "
                "not deleted."
            )
        if self.conflicts:
            out.append(
                f"{_files(self.conflicts)} there {'looks' if self.conflicts == 1 else 'look'} "
                "like a second version made by a sync program. It is a copy like the others and "
                "can be restored; the app does not count or delete it."
            )
        return out


class _Hashing:
    """Reads a file and takes the check sum of what passes."""

    def __init__(self, inner: BinaryIO) -> None:
        self._inner = inner
        self.digest = hashlib.sha256()

    def read(self, size: int = -1) -> bytes:
        data = self._inner.read(size)
        self.digest.update(data)
        return data


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for block in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _is_ours(path: Path, set_id: bytes) -> bool:
    with path.open("rb") as fh:
        return copy_set_id(fh) == set_id


def _unfinished(name: str) -> bool:
    return name.endswith(PARTIAL)


def _files(n: int) -> str:
    return f"{n} file{'' if n == 1 else 's'}"


def _are(n: int) -> str:
    return "is" if n == 1 else "are"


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
