"""Vault for passwords and keys: open, lock, read and change (docs/specs/vault.md).

Not ``application/vault.py``, which exports notes as Markdown. This service writes nothing to the
database or the application log; ``note`` gets one of three words for the audit log.

Locks: ``_file`` for whatever derives a key or writes (seconds), ``_state`` for the data in memory
(instant). Reading and "Lock now" therefore never wait for a save. ``_file`` is taken first.
"""

from __future__ import annotations

import hashlib
import hmac
import math
import secrets
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field

from ppos.application.ports import VaultCipher, VaultFile, VaultFileStore, VaultVersion
from ppos.domain import secrets_vault as v
from ppos.domain.secret_generator import random_words
from ppos.domain.vault_sync import VaultSyncError, check_for_sync, good_for_sync, merge
from ppos.shared.clock import Clock, new_id
from ppos.shared.errors import ConflictError, LockedError, ValidationError

FORGOTTEN = 3  # wrong attempts before the answer names the way out
FREE_ATTEMPTS = 5  # then a growing wait between attempts
MAX_WAIT = 300.0
SLEPT = 2.0  # seconds of suspend that lock the vault
TICK = 15.0  # seconds: after a suspend the data is gone from memory this soon at the latest
_LOCKED = "the vault is locked: enter its passphrase"
_REPLACED = (
    "the vault file was replaced by another copy, so nothing was saved. Unlock to see it; "
    "the state you had open is among the previous versions"
)


def boot_time() -> float:
    """Seconds that also count while the computer sleeps (``monotonic`` stops on Linux): a laptop
    that was closed for an hour has been idle for an hour."""
    clock = getattr(time, "CLOCK_BOOTTIME", None)
    return time.monotonic() if clock is None else time.clock_gettime(clock)


def suspended_time() -> float:
    """Seconds this computer has been asleep since it started. Grows only by suspending."""
    return boot_time() - time.monotonic()


@dataclass(frozen=True)
class Window:
    """Who is asking: the random token a window got when it unlocked the vault, and the paired
    browser it runs in. A token does not work in another browser."""

    token: str | None = field(default=None, repr=False)
    browser: str = field(default="", repr=False)

    def key(self) -> bytes:
        browser = hashlib.sha256(self.browser.encode("utf-8", "surrogatepass")).digest()
        token = (self.token or "").encode("utf-8", "surrogatepass")
        return hashlib.sha256(browser + token).digest()


NOBODY = Window()


@dataclass
class _Session:
    """What is in memory while the vault is open."""

    passphrase: bytearray = field(repr=False)
    doc: v.VaultDoc = field(repr=False)
    digest: str
    last_used: float
    asleep: float  # ``suspended_time`` when it was opened
    # Every window that gave the passphrase holds a random token; here only their hashes.
    windows: set[bytes] = field(default_factory=set, repr=False)

    def new_window(self, browser: str) -> str:
        token = secrets.token_urlsafe(32)
        self.windows.add(Window(token, browser).key())
        return token

    def wipe(self) -> None:
        """Best effort: Python may have made other copies."""
        for i in range(len(self.passphrase)):
            self.passphrase[i] = 0


@dataclass(frozen=True)
class VaultStatus:
    state: str  # none | versions_only (offer to open one) | locked | unlocked
    seconds_left: int | None
    idle_minutes: int | None
    revision: int | None
    work_factor: int | None  # log2 of the scrypt cost of the file
    this_window: bool  # the caller unlocked it itself; else only the state is told
    versions: list[VaultVersion]  # only when the file is missing or was not written here
    weak: bool  # saved in a busy moment with less than full strength; every save tries again

    @property
    def exists(self) -> bool:
        return self.state in ("locked", "unlocked")

    @property
    def unlocked(self) -> bool:
        return self.state == "unlocked"


@dataclass(frozen=True)
class BroughtIn:
    """The vault file after a copy from another place was looked at."""

    digest: str
    good: bool  # its passphrase is strong enough to be sent
    both_changed: tuple[str, ...] = ()  # ids of entries that now show two versions of a value
    token: str | None = field(default=None, repr=False)  # when the passphrase is another one now
    older: bool = False  # one of the two did not go on from the last common state


class SecretsVaultService:
    def __init__(
        self,
        store: VaultFileStore,
        cipher: VaultCipher,
        clock: Clock,
        now: Callable[[], float] = boot_time,
        *,
        asleep: Callable[[], float] = suspended_time,
        protect: Callable[[], None] = lambda: None,
        note: Callable[[str], None] = lambda _word: None,
        watch: bool = True,
    ) -> None:
        self._store = store
        self._cipher = cipher
        self._clock = clock
        self._now = now
        self._asleep = asleep
        self._protect = protect  # called before a passphrase is used (no core dumps)
        self._watch = watch  # False in tests that move the time by hand
        # The timer writes outside of any request: the app makes it wait for a running restore.
        self.from_the_timer: Callable[[Callable[[], None]], None] = lambda write: write()
        # The sync (application/vault_sync.py): told about every file that was saved or opened, with
        # whether its passphrase may leave this computer. Quick, never raises.
        self.on_file: Callable[[str, bool], None] = lambda _digest, _good: None
        self.needs_strong: Callable[[], bool] = lambda: False  # is the sync on?
        self._timed_out = False  # locked by the clock, and not noted yet
        self._note = note  # "unlocked", "locked" or "changed"; must not raise
        self._call = threading.Lock()
        self._file = threading.RLock()
        self._state = threading.Lock()
        self._session: _Session | None = None
        self._epoch = 0  # goes up with every lock: an unlock that was under way must not win
        self._closed = threading.Event()
        self._fails = 0
        self._wait_until = 0.0

    # ----------------------------------------------------------------- status
    def _alive(self) -> _Session | None:
        """The open session, unless it was idle for too long or the computer was asleep since
        (call with ``_state`` held)."""
        s = self._session
        if s is not None and (
            self._now() - s.last_used >= s.doc.idle_minutes * 60
            or self._asleep() - s.asleep > SLEPT
        ):
            self._drop()
            self._timed_out = True
            return None
        return s

    def _drop(self) -> None:
        if self._session is not None:
            self._session.wipe()
        self._session = None
        self._epoch += 1
        self._closed.set()

    def _has_window(self, session: _Session | None, window: Window) -> bool:
        if session is None or not window.token:
            return False
        given, found = window.key(), False
        for known in session.windows:  # always all of them: the time says nothing
            found |= hmac.compare_digest(known, given)
        return found

    def _of_window(self, window: Window) -> _Session:
        """The open session, for a window that unlocked it (call with ``_state`` held). Every read
        and change asks here at the moment it takes the data, not only when it arrives: "Lock now"
        may have come in between."""
        s = self._alive()
        if s is None or not self._has_window(s, window):
            raise LockedError(_LOCKED)
        return s

    def check_window(self, window: Window) -> None:
        with self._state:
            self._of_window(window)

    def status(self, window: Window = NOBODY) -> VaultStatus:
        """Does not count as use."""
        file = self._store.read()
        work = self._cipher.work_factor(file.blob) if file else None
        without = "versions_only" if file is None and self._store.has_versions() else "none"
        ours = file is not None and self._store.knows(file.digest)
        versions = [] if ours or (without == "none" and file is None) else self._store.versions()
        with self._state:
            s = self._alive()
            mine = s if self._has_window(s, window) else None
            left = mine.doc.idle_minutes * 60 - (self._now() - mine.last_used) if mine else 0
            return VaultStatus(
                state=without if file is None else "unlocked" if s else "locked",
                seconds_left=max(0, int(left)) if mine else None,
                idle_minutes=mine.doc.idle_minutes if mine else None,
                revision=mine.doc.revision if mine else None,
                this_window=mine is not None,
                versions=versions,
                work_factor=work,
                weak=work is not None and work < v.GOOD_WORK,
            )

    def lock(self) -> None:
        """For every window."""
        with self._state:
            was_open = self._alive() is not None
            self._drop()
        if was_open:
            self._note("locked")

    def reload(self) -> None:
        """After a restore replaced the data: the next unlock reads the file that is there now."""
        with self._state:
            self._drop()

    # ----------------------------------------------------------- open and close
    @contextmanager
    def one_call(self) -> Iterator[None]:
        """For the API: a slow call while another one runs is refused at once, never queued."""
        if not self._call.acquire(blocking=False):
            raise v.VaultBusyError
        try:
            yield
        finally:
            self._call.release()

    @contextmanager
    def _one_at_a_time(self) -> Iterator[None]:
        """Each attempt needs up to a gigabyte: never two at once, and no queue."""
        if not self._file.acquire(blocking=False):
            raise v.VaultBusyError
        try:
            yield
        finally:
            self._file.release()

    def _try_open(self, passphrase: bytes, *, anyway: bool = False) -> tuple[v.VaultDoc, str]:
        """Read and decrypt the vault file. If the vault is open and the file is not a successor of
        what is open, it locks instead."""
        file = self._store.read()
        if file is None:
            if self._store.has_versions():
                raise v.VaultFileError("the vault file is missing: open a previous version")
            raise v.VaultFileError("there is no vault yet")
        found = self._decrypt(file, passphrase, anyway=anyway)
        with self._state:
            s = self._alive()
            if s is None or found.follows(s.doc):
                return found, file.digest
            self._drop()
        raise LockedError(_REPLACED)

    def _decrypt(
        self, file: VaultFile, passphrase: bytes, *, anyway: bool, elsewhere: bool = False
    ) -> v.VaultDoc:
        """Wrong passphrases are counted and slowed down."""
        with self._state:
            wait = self._wait_until - self._now()
        if wait > 0:
            raise v.VaultWaitError(math.ceil(wait))
        wrong = often = False
        payload = b""
        try:
            payload = self._cipher.decrypt(file.blob, passphrase, anyway=anyway)
        except v.WrongPassphraseError:
            wrong = True
        with self._state:
            if wrong:
                self._fails += 1
                often = self._fails >= FORGOTTEN
                if self._fails >= FREE_ATTEMPTS:
                    grow = min(self._fails - FREE_ATTEMPTS + 1, 10)
                    self._wait_until = self._now() + min(MAX_WAIT, 2.0**grow)
            else:
                self._fails = 0
        if wrong:
            if elsewhere:
                hint = " in the other place"
            elif not self._store.knows(file.digest):
                hint = " (or the file was damaged or replaced: you can open a previous version)"
            else:
                hint = f". {v.WAY_OUT}" if often else ""
            raise v.WrongPassphraseError(f"that passphrase does not open the vault{hint}")
        return v.load(payload)

    def _start(
        self,
        epoch: int,
        passphrase: bytes,
        doc: v.VaultDoc,
        digest: str,
        browser: str,
        *,
        keep_windows: bool = False,
    ) -> str | None:
        """The token for the calling window. None: "Lock now" was pressed in the meantime, so it
        stays locked."""
        with self._state:
            if self._epoch != epoch:
                return None
            new = _Session(bytearray(passphrase), doc, digest, self._now(), self._asleep())
            if self._session is not None:
                if keep_windows:
                    new.windows |= self._session.windows
                self._session.wipe()
            self._session = new
            self._closed.set()  # ends the watcher of the session before
            self._closed = threading.Event()
            if self._watch:
                try:
                    threading.Thread(
                        target=self._watcher, args=(self._closed,), name="vault-idle", daemon=True
                    ).start()
                except RuntimeError:  # no thread left: without the idle timer it does not open
                    self._drop()
                    return None
            return new.new_window(browser)

    def _watcher(self, closed: threading.Event) -> None:
        """Forget the data when the time is up, without waiting for the next request."""
        self._watch_until(closed)
        with self._state:
            timed_out, self._timed_out = self._timed_out, False
        if timed_out:
            self.from_the_timer(lambda: self._note("locked"))

    def _watch_until(self, closed: threading.Event) -> None:
        wait = 0.0
        while not closed.wait(wait):
            with self._state:
                if closed.is_set():
                    return
                s = self._alive()
                if s is None:
                    return
                left = s.doc.idle_minutes * 60 - (self._now() - s.last_used)
            wait = min(TICK, max(0.05, left))

    def _epoch_now(self) -> int:
        with self._state:
            return self._epoch

    def suggest(self) -> str:
        """Random words for the first passphrase, before there is a vault."""
        if self._store.read() is not None or self._store.has_versions():
            raise ConflictError("there is a vault already")
        return random_words().value

    def create(self, passphrase: str, browser: str = "") -> str | None:
        """A new, empty vault. Returns the token of this window; None: made, but locked in the
        meantime."""
        secret = self._new_secret(passphrase)
        self._protect()
        epoch = self._epoch_now()
        with self._one_at_a_time(), self._store.exclusive():
            if self._store.read() is not None:
                raise ConflictError("there is a vault already")
            if self._store.has_versions():
                raise ConflictError("there are previous versions of a vault: open one of them")
            doc = v.new_doc(new_id(), _save_id(), self._clock.now())
            digest = self._write(doc, secret, None, strong=True)
            token = self._start(epoch, secret, doc, digest, browser)
        self._note("changed")
        self.on_file(digest, good_for_sync(secret))
        return token

    def _new_secret(self, passphrase: str) -> bytes:
        secret = v.check_passphrase(passphrase)
        if self.needs_strong():
            check_for_sync(secret)
        return secret

    def unlock(
        self,
        passphrase: str,
        version: str | None = None,
        window: Window = NOBODY,
        *,
        anyway: bool = False,
    ) -> str:
        """Returns a token for this window. ``version``: open that previous version instead and
        make it the current file (what it replaces is kept). That needs an open window, unless the
        current file is missing or not ours: else an old passphrase would be enough to put an old
        state in place. ``anyway``: also a file that needs much more memory than usual."""
        secret = v.normalise_passphrase(passphrase)
        self._protect()
        epoch = self._epoch_now()
        with self._one_at_a_time():
            token = (
                self._unlock_version(epoch, secret, version, window, anyway=anyway)
                if version is not None
                else self._unlock_file(epoch, secret, window.browser, anyway=anyway)
            )
        if token is None:
            raise LockedError(_LOCKED)
        self._note("unlocked")
        self._tell_sync()
        return token

    def _tell_sync(self) -> None:
        found = self.open_file()
        if found is not None:
            self.on_file(*found)

    def open_file(self) -> tuple[str, bool] | None:
        """The checksum of the open file, and whether its passphrase is good enough for the sync.
        None: locked. Does not count as use."""
        with self._state:
            s = self._alive()
            if s is None:
                return None
            digest, secret = s.digest, bytes(s.passphrase)
        return digest, good_for_sync(secret)

    def _unlock_file(self, epoch: int, secret: bytes, browser: str, *, anyway: bool) -> str | None:
        doc, digest = self._try_open(secret, anyway=anyway)
        with self._state:
            s = self._alive()
            if s is not None and s.digest == digest and self._epoch == epoch:
                s.last_used = self._now()  # open already: what is in memory stays
                return s.new_window(browser)
        return self._start(epoch, secret, doc, digest, browser, keep_windows=True)

    def _unlock_version(
        self, epoch: int, secret: bytes, name: str, window: Window, *, anyway: bool
    ) -> str | None:
        file = self._store.read()
        if file is not None and self._store.knows(file.digest):
            with self._state:
                if not self._has_window(self._alive(), window):
                    raise v.VaultNeedsCurrentError
        version = self._store.read_version(name)
        doc = self._decrypt(version, secret, anyway=anyway)
        with self._state:
            if self._epoch != epoch:
                return None
            self._drop()  # the other windows showed another state
            epoch = self._epoch
        self._store.restore(name)
        return self._start(epoch, secret, doc, version.digest, window.browser)

    def change_passphrase(self, window: Window, current: str, new: str) -> str | None:
        """Returns a new token for this window; the other windows have to unlock again. None:
        changed, but locked in the meantime. An error always means
        that the old passphrase is still the valid one. Previous versions, backups and copies
        elsewhere open with the old one for ever."""
        secret = self._new_secret(new)
        old = v.normalise_passphrase(current)
        self._protect()
        with self._one_at_a_time(), self._store.exclusive():
            with self._state:
                self._of_window(window)
                epoch = self._epoch
            doc, digest = self._try_open(old)
            doc = v.next_save(doc, _save_id(), self._clock.now())
            digest = self._write(doc, secret, digest, strong=True)
            token = self._start(epoch, secret, doc, digest, window.browser)
        self._note("changed")
        self.on_file(digest, good_for_sync(secret))
        return token

    def check_sheet(self, window: Window, passphrase: str) -> None:
        """Does what is written on the recovery sheet open the file? A wrong one is an attempt."""
        secret = v.normalise_passphrase(passphrase)
        self._protect()
        with self._one_at_a_time():
            self.check_window(window)
            file = self._store.read()
            if file is None:
                raise v.VaultFileError("the vault file is missing: open a previous version")
            self._decrypt(file, secret, anyway=False)

    # ------------------------------------------------------ a copy from another place
    def start_from(
        self, blob: bytes, passphrase: str, browser: str = "", *, anyway: bool = False
    ) -> str | None:
        """A computer without a vault takes over an existing one. Written only after the passphrase
        opened it. None: done, but locked in the meantime."""
        secret = v.normalise_passphrase(passphrase)
        self._protect()
        epoch = self._epoch_now()
        with self._one_at_a_time(), self._store.exclusive():
            if self._store.read() is not None or self._store.has_versions():
                raise ConflictError("there is a vault on this computer already")
            file = VaultFile(blob, hashlib.sha256(blob).hexdigest())
            doc = self._decrypt(file, secret, anyway=anyway, elsewhere=True)
            digest = self._store.adopt(blob, None)
            token = self._start(epoch, secret, doc, digest, browser)
        self._note("changed")
        self.on_file(digest, good_for_sync(secret))
        return token

    def bring_in(
        self,
        blob: bytes,
        base: bytes | None,
        passphrase: str | None = None,
        window: Window | None = None,
        *,
        anyway: bool = False,
    ) -> BroughtIn:
        """The vault and a copy that was changed elsewhere. A successor of ours becomes the current
        file, an older state of ours is ignored, and two that were changed apart are merged
        (``base``: the last file both had). Only while the vault is open, and only what opens and
        belongs to the same vault. ``passphrase``: the other one, when it is not the same.
        Not a use of the vault: it does not extend the idle time."""
        given = None if passphrase is None else v.normalise_passphrase(passphrase)
        self._protect()
        with self._file, self._store.exclusive():
            with self._state:
                s = self._alive() if window is None else self._of_window(window)
                if s is None:
                    raise VaultSyncError("unlock")
                epoch, secret, doc, digest = self._epoch, bytes(s.passphrase), s.doc, s.digest
            doc, digest = self._latest(secret, doc, digest)
            theirs_secret = secret if given is None else given
            theirs = self._open_theirs(blob, theirs_secret, given is not None, anyway=anyway)
            if theirs.vault_id != doc.vault_id:
                raise VaultSyncError("other_vault")
            both: tuple[str, ...] = ()
            older = False
            if theirs.follows(doc):
                new, keep = theirs, theirs_secret
                digest = self._store.adopt(blob, digest)
            elif doc.follows(theirs):
                self._remember(s, doc, digest)
                return BroughtIn(digest, good_for_sync(secret))
            else:
                before, keep = self._open_base(base, secret, theirs_secret)
                if before is not None and not (theirs.follows(before) and doc.follows(before)):
                    # An older state somebody went on from. What it lacks was not deleted, and its
                    # passphrase may be one that was given up: that of the line that goes on stays.
                    keep = theirs_secret if theirs.follows(before) else secret
                    before, older = None, True
                merged = merge(doc, theirs, before, _save_id(), self._clock.now())
                new, both = merged.doc, merged.both_changed
                if older:  # every entry that looks different now is worth a look
                    here = {e.id: e.content for e in doc.entries}
                    both = tuple(
                        e.id for e in new.entries if here.get(e.id, e.content) != e.content
                    )
                try:
                    digest = self._write(new, keep, digest, strong=True)
                except ValidationError:
                    raise VaultSyncError("too_large") from None
            token = None
            if keep == secret:
                self._remember(s, new, digest)
            else:  # as after a change of the passphrase: the other windows have to unlock again
                browser = window.browser if window else ""
                token = self._start(epoch, keep, new, digest, browser)
        self._note("changed")
        return BroughtIn(digest, good_for_sync(keep), both, token, older)

    def _open_theirs(
        self, blob: bytes, secret: bytes, counted: bool, *, anyway: bool
    ) -> v.VaultDoc:
        if counted:  # somebody typed it
            file = VaultFile(blob, hashlib.sha256(blob).hexdigest())
            return self._decrypt(file, secret, anyway=anyway, elsewhere=True)
        try:
            return v.load(self._cipher.decrypt(blob, secret))
        except v.WrongPassphraseError:
            reason = "passphrase"
        except v.VaultCostlyError:
            reason = "costly"
        except v.VaultFileError:
            reason = "unreadable"
        raise VaultSyncError(reason)

    def _open_base(
        self, base: bytes | None, ours: bytes, theirs: bytes
    ) -> tuple[v.VaultDoc | None, bytes]:
        """The last common state, and the passphrase for the merged file: of two different ones
        the newer, which is the one the common state does not open with."""
        doc, keep = None, ours
        for secret, other in ((ours, theirs), (theirs, ours)):
            if base is None:
                break
            try:
                doc = v.load(self._cipher.decrypt(base, secret))
                keep = other
                break
            except (v.WrongPassphraseError, v.VaultFileError):
                if ours == theirs:
                    break
        return doc, keep

    # --------------------------------------------------------- previous versions
    def versions(self, window: Window) -> list[VaultVersion]:
        self.check_window(window)
        return self._store.versions()

    # ---------------------------------------------------------------- reading
    def _open_doc(self, window: Window) -> v.VaultDoc:
        with self._state:
            s = self._of_window(window)
            s.last_used = self._now()
            return s.doc

    def entries(self, window: Window, *, deleted: bool = False) -> list[v.EntrySummary]:
        doc = self._open_doc(window)
        return [v.summarise(e) for e in doc.entries if (e.deleted_at is not None) == deleted]

    def entry(self, window: Window, entry_id: str) -> v.EntryDetail:
        return v.describe(v.find(self._open_doc(window), entry_id))

    def reveal(self, window: Window, entry_id: str, what: str, revision: int | None = None) -> str:
        """One value: ``secret``, ``notes`` or ``field:<id>``."""
        return v.reveal(v.find(self._open_doc(window), entry_id), what, revision)

    # ---------------------------------------------------------------- changing
    def add(
        self, window: Window, entry_id: str, kind: v.EntryKind, content: v.Content
    ) -> v.EntryDetail:
        now = self._clock.now()
        doc = self._save(window, lambda d: v.add_entry(d, entry_id, kind, content, now))
        return v.describe(v.find(doc, entry_id))

    def update(
        self, window: Window, entry_id: str, base_revision: int, changes: v.Changes
    ) -> v.EntryDetail:
        now = self._clock.now()
        doc = self._save(window, lambda d: v.update_entry(d, entry_id, base_revision, changes, now))
        return v.describe(v.find(doc, entry_id))

    def delete(self, window: Window, entry_id: str, base_revision: int) -> v.EntryDetail:
        now = self._clock.now()
        doc = self._save(window, lambda d: v.delete_entry(d, entry_id, base_revision, now))
        return v.describe(v.find(doc, entry_id))

    def restore(self, window: Window, entry_id: str) -> v.EntryDetail:
        now = self._clock.now()
        doc = self._save(window, lambda d: v.restore_entry(d, entry_id, now))
        return v.describe(v.find(doc, entry_id))

    def delete_forever(self, window: Window, entry_id: str, base_revision: int) -> None:
        self._save(window, lambda d: v.purge_entry(d, entry_id, base_revision))

    def set_idle_minutes(self, window: Window, minutes: int) -> None:
        self._save(window, lambda d: v.set_idle(d, minutes))

    def _save(self, window: Window, change: Callable[[v.VaultDoc], v.VaultDoc]) -> v.VaultDoc:
        """Apply a change to the latest state, write it and return it. On any error nothing
        changed, neither on disk nor in memory."""
        self._open_doc(window)  # locked: say so before waiting for another save
        with self._file, self._store.exclusive():
            with self._state:
                s = self._of_window(window)
                s.last_used = self._now()
                passphrase, doc, digest = bytes(s.passphrase), s.doc, s.digest
            doc, digest = self._latest(passphrase, doc, digest)
            new = change(doc)
            if new is doc:
                self._remember(s, doc, digest)
                return doc
            new = v.next_save(new, _save_id(), self._clock.now())
            digest = self._write(new, passphrase, digest)
            self._remember(s, new, digest)
        self._note("changed")
        self.on_file(digest, good_for_sync(passphrase))
        return new

    def _remember(self, session: _Session, doc: v.VaultDoc, digest: str) -> None:
        with self._state:
            if self._session is session:  # else locked meanwhile: written, but not kept in memory
                session.doc, session.digest = doc, digest

    def _latest(self, passphrase: bytes, doc: v.VaultDoc, digest: str) -> tuple[v.VaultDoc, str]:
        """What is on disk now. Normally what we have; else a successor of it, or we lock."""
        file = self._store.read()
        if file is None:
            raise v.VaultFileError(
                "the vault file is missing: nothing was saved. Open a previous version"
            )
        if file.digest == digest:
            return doc, digest
        found: v.VaultDoc | None = None
        try:
            found = v.load(self._cipher.decrypt(file.blob, passphrase))
        except v.WrongPassphraseError:
            pass
        except v.VaultFileError:
            self.lock()
            raise
        if found is None:
            self.lock()
            raise LockedError("the vault file was changed and has another passphrase: unlock again")
        if not found.follows(doc):
            self.lock()
            raise LockedError(_REPLACED)
        return found, file.digest

    def _write(
        self, doc: v.VaultDoc, passphrase: bytes, expected: str | None, *, strong: bool = False
    ) -> str:
        blob = self._cipher.encrypt(v.dump(doc), passphrase, strong=strong)
        return self._store.write(blob, expected)


def _save_id() -> str:
    return secrets.token_hex(8)
