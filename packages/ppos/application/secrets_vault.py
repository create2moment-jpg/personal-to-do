"""Vault for passwords and keys: open, lock, read and change (docs/specs/vault.md).

Not ``application/vault.py``, which exports notes as Markdown. This service writes nothing to the
database or the application log; ``note`` gets one of three words for the audit log.

Locks: ``_file`` for whatever derives a key or writes (seconds), ``_state`` for the data in memory
(instant). Reading and "Lock now" therefore never wait for a save. ``_file`` is taken first.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field

from ppos.application.ports import VaultCipher, VaultFile, VaultFileStore, VaultVersion
from ppos.domain import secrets_vault as v
from ppos.domain.secret_generator import random_words
from ppos.shared.clock import Clock, new_id
from ppos.shared.errors import ConflictError, LockedError, TooManyAttemptsError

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

    def new_window(self) -> str:
        token = secrets.token_urlsafe(32)
        self.windows.add(_hash(token))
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

    def _has_window(self, session: _Session | None, window: str | None) -> bool:
        if session is None or not window:
            return False
        given, found = _hash(window), False
        for known in session.windows:  # always all of them: the time says nothing
            found |= hmac.compare_digest(known, given)
        return found

    def check_window(self, window: str | None) -> None:
        """Does this token belong to a window that unlocked the vault as it is open now?"""
        with self._state:
            if not self._has_window(self._alive(), window):
                raise LockedError(_LOCKED)

    def status(self, window: str | None = None) -> VaultStatus:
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

    def _try_open(self, passphrase: bytes) -> tuple[v.VaultDoc, str]:
        """Read and decrypt the vault file. If the vault is open and the file is not a successor of
        what is open, it locks instead."""
        file = self._store.read()
        if file is None:
            if self._store.has_versions():
                raise v.VaultFileError("the vault file is missing: open a previous version")
            raise v.VaultFileError("there is no vault yet")
        found = self._decrypt(file, passphrase)
        with self._state:
            s = self._alive()
            if s is None or found.follows(s.doc):
                return found, file.digest
            self._drop()
        raise LockedError(_REPLACED)

    def _decrypt(self, file: VaultFile, passphrase: bytes) -> v.VaultDoc:
        """Wrong passphrases are counted and slowed down."""
        with self._state:
            wait = self._wait_until - self._now()
        if wait > 0:
            raise TooManyAttemptsError(f"too many wrong attempts: try again in {int(wait) + 1} s")
        wrong = False
        payload = b""
        try:
            payload = self._cipher.decrypt(file.blob, passphrase)
        except v.WrongPassphraseError:
            wrong = True
        with self._state:
            if wrong:
                self._fails += 1
                if self._fails >= FREE_ATTEMPTS:
                    grow = min(self._fails - FREE_ATTEMPTS + 1, 10)
                    self._wait_until = self._now() + min(MAX_WAIT, 2.0**grow)
            else:
                self._fails = 0
        if wrong:
            hint = (
                ""
                if self._store.knows(file.digest)
                else " (or the file was damaged or replaced: you can open a previous version)"
            )
            raise v.WrongPassphraseError(f"that passphrase does not open the vault{hint}")
        return v.load(payload)

    def _start(
        self,
        epoch: int,
        passphrase: bytes,
        doc: v.VaultDoc,
        digest: str,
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
            return new.new_window()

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

    def create(self, passphrase: str) -> str | None:
        """A new, empty vault. Returns the token of this window; None: made, but locked in the
        meantime."""
        secret = v.check_passphrase(passphrase)
        self._protect()
        epoch = self._epoch_now()
        with self._one_at_a_time(), self._store.exclusive():
            if self._store.read() is not None:
                raise ConflictError("there is a vault already")
            if self._store.has_versions():
                raise ConflictError("there are previous versions of a vault: open one of them")
            doc = v.new_doc(new_id(), _save_id(), self._clock.now())
            digest = self._write(doc, secret, None, strong=True)
            window = self._start(epoch, secret, doc, digest)
        self._note("changed")
        return window

    def unlock(self, passphrase: str, version: str | None = None, window: str | None = None) -> str:
        """Returns the token of this window. ``version``: open that previous version instead and
        make it the current file (what it replaces is kept). That needs an open window, unless the
        current file is missing or not ours: else an old passphrase would be enough to put an old
        state in place."""
        secret = v.normalise_passphrase(passphrase)
        self._protect()
        epoch = self._epoch_now()
        with self._one_at_a_time():
            token = (
                self._unlock_version(epoch, secret, version, window)
                if version is not None
                else self._unlock_file(epoch, secret)
            )
        if token is None:
            raise LockedError(_LOCKED)
        self._note("unlocked")
        return token

    def _unlock_file(self, epoch: int, secret: bytes) -> str | None:
        doc, digest = self._try_open(secret)
        with self._state:
            s = self._alive()
            if s is not None and s.digest == digest and self._epoch == epoch:
                s.last_used = self._now()  # open already: what is in memory stays
                return s.new_window()
        return self._start(epoch, secret, doc, digest, keep_windows=True)

    def _unlock_version(
        self, epoch: int, secret: bytes, name: str, window: str | None
    ) -> str | None:
        file = self._store.read()
        if file is not None and self._store.knows(file.digest):
            self.check_window(window)
        version = self._store.read_version(name)
        doc = self._decrypt(version, secret)
        with self._state:
            if self._epoch != epoch:
                return None
            self._drop()  # the other windows showed another state
            epoch = self._epoch
        self._store.restore(name)
        return self._start(epoch, secret, doc, version.digest)

    def change_passphrase(self, current: str, new: str) -> str | None:
        """Returns a new token for this window; the other windows have to unlock again. None:
        changed, but locked in the meantime. An error always means
        that the old passphrase is still the valid one. Previous versions, backups and copies
        elsewhere open with the old one for ever."""
        secret = v.check_passphrase(new)
        old = v.normalise_passphrase(current)
        self._protect()
        epoch = self._epoch_now()
        with self._one_at_a_time(), self._store.exclusive():
            doc, digest = self._try_open(old)
            doc = v.next_save(doc, _save_id(), self._clock.now())
            digest = self._write(doc, secret, digest, strong=True)
            window = self._start(epoch, secret, doc, digest)
        self._note("changed")
        return window

    # --------------------------------------------------------- previous versions
    def versions(self) -> list[VaultVersion]:
        return self._store.versions()

    # ---------------------------------------------------------------- reading
    def _open_doc(self) -> v.VaultDoc:
        with self._state:
            s = self._alive()
            if s is None:
                raise LockedError(_LOCKED)
            s.last_used = self._now()
            return s.doc

    def entries(self, *, deleted: bool = False) -> list[v.EntrySummary]:
        doc = self._open_doc()
        return [v.summarise(e) for e in doc.entries if (e.deleted_at is not None) == deleted]

    def entry(self, entry_id: str) -> v.EntryDetail:
        return v.describe(v.find(self._open_doc(), entry_id))

    def reveal(self, entry_id: str, what: str, revision: int | None = None) -> str:
        """One value: ``secret``, ``notes`` or ``field:<id>``."""
        return v.reveal(v.find(self._open_doc(), entry_id), what, revision)

    # ---------------------------------------------------------------- changing
    def add(self, entry_id: str, kind: v.EntryKind, content: v.Content) -> v.EntryDetail:
        now = self._clock.now()
        doc = self._save(lambda d: v.add_entry(d, entry_id, kind, content, now))
        return v.describe(v.find(doc, entry_id))

    def update(self, entry_id: str, base_revision: int, changes: v.Changes) -> v.EntryDetail:
        now = self._clock.now()
        doc = self._save(lambda d: v.update_entry(d, entry_id, base_revision, changes, now))
        return v.describe(v.find(doc, entry_id))

    def delete(self, entry_id: str, base_revision: int) -> v.EntryDetail:
        now = self._clock.now()
        doc = self._save(lambda d: v.delete_entry(d, entry_id, base_revision, now))
        return v.describe(v.find(doc, entry_id))

    def restore(self, entry_id: str) -> v.EntryDetail:
        now = self._clock.now()
        doc = self._save(lambda d: v.restore_entry(d, entry_id, now))
        return v.describe(v.find(doc, entry_id))

    def delete_forever(self, entry_id: str, base_revision: int) -> None:
        self._save(lambda d: v.purge_entry(d, entry_id, base_revision))

    def set_idle_minutes(self, minutes: int) -> None:
        self._save(lambda d: v.set_idle(d, minutes))

    def _save(self, change: Callable[[v.VaultDoc], v.VaultDoc]) -> v.VaultDoc:
        """Apply a change to the latest state, write it and return it. On any error nothing
        changed, neither on disk nor in memory."""
        self._open_doc()  # locked: say so before waiting for another save
        with self._file, self._store.exclusive():
            with self._state:
                s = self._alive()
                if s is None:
                    raise LockedError(_LOCKED)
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


def _hash(token: str) -> bytes:
    return hashlib.sha256(token.encode("utf-8", "surrogatepass")).digest()


def _save_id() -> str:
    return secrets.token_hex(8)
