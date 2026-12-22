"""Vault for passwords and keys: open, lock, read and change (docs/specs/vault.md).

Not ``application/vault.py``, which exports notes as Markdown. This service writes nothing to the
database, the audit log or the application log.

Locks: ``_file`` for whatever derives a key or writes (seconds), ``_state`` for the data in memory
(instant). Reading and "Lock now" therefore never wait for a save. ``_file`` is taken first.
"""

from __future__ import annotations

import secrets
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field

from ppos.application.ports import VaultCipher, VaultFileStore, VaultVersion
from ppos.domain import secrets_vault as v
from ppos.shared.clock import Clock, new_id
from ppos.shared.errors import ConflictError, LockedError, TooManyAttemptsError

FREE_ATTEMPTS = 5  # then a growing wait between attempts
MAX_WAIT = 300.0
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


@dataclass
class _Session:
    """What is in memory while the vault is open."""

    passphrase: bytearray = field(repr=False)
    doc: v.VaultDoc = field(repr=False)
    digest: str
    work: int
    last_used: float

    def wipe(self) -> None:
        """Best effort: Python may have made other copies."""
        for i in range(len(self.passphrase)):
            self.passphrase[i] = 0


@dataclass(frozen=True)
class VaultStatus:
    exists: bool
    unlocked: bool
    seconds_left: int
    idle_minutes: int | None  # known only while unlocked: it is stored inside the vault
    revision: int | None
    work_factor: int | None  # log2 of the scrypt cost of the file
    versions_only: bool  # no vault file, but previous versions: offer to open one


class SecretsVaultService:
    def __init__(
        self,
        store: VaultFileStore,
        cipher: VaultCipher,
        clock: Clock,
        now: Callable[[], float] = boot_time,
        *,
        watch: bool = True,
    ) -> None:
        self._store = store
        self._cipher = cipher
        self._clock = clock
        self._now = now
        self._watch = watch  # False in tests that move the time by hand
        self._file = threading.RLock()
        self._state = threading.Lock()
        self._session: _Session | None = None
        self._epoch = 0  # goes up with every lock: an unlock that was under way must not win
        self._closed = threading.Event()
        self._fails = 0
        self._wait_until = 0.0

    # ----------------------------------------------------------------- status
    def _alive(self) -> _Session | None:
        """The open session, unless it was idle for too long (call with ``_state`` held)."""
        s = self._session
        if s is not None and self._now() - s.last_used >= s.doc.idle_minutes * 60:
            self._drop()
            return None
        return s

    def _drop(self) -> None:
        if self._session is not None:
            self._session.wipe()
        self._session = None
        self._epoch += 1
        self._closed.set()

    def status(self) -> VaultStatus:
        """Does not count as use."""
        file = self._store.read()
        only_versions = file is None and bool(self._store.versions())
        with self._state:
            s = self._alive()
            left = s.doc.idle_minutes * 60 - (self._now() - s.last_used) if s else 0
            return VaultStatus(
                exists=file is not None,
                unlocked=s is not None,
                seconds_left=max(0, int(left)),
                idle_minutes=s.doc.idle_minutes if s else None,
                revision=s.doc.revision if s else None,
                work_factor=self._cipher.work_factor(file.blob) if file else None,
                versions_only=only_versions,
            )

    def lock(self) -> None:
        with self._state:
            self._drop()

    reload = lock  # after a restore replaced the data: the next unlock reads the new file

    # ----------------------------------------------------------- open and close
    @contextmanager
    def _one_at_a_time(self) -> Iterator[None]:
        """Each attempt needs up to a gigabyte: never two at once, and no queue."""
        if not self._file.acquire(blocking=False):
            raise TooManyAttemptsError("the vault is busy: try again in a moment")
        try:
            yield
        finally:
            self._file.release()

    def _try_open(self, passphrase: bytes) -> tuple[v.VaultDoc, str, int]:
        """Read and decrypt the file; wrong passphrases are counted and slowed down."""
        with self._state:
            wait = self._wait_until - self._now()
        if wait > 0:
            raise TooManyAttemptsError(f"too many wrong attempts: try again in {int(wait) + 1} s")
        file = self._store.read()
        if file is None:
            if self._store.versions():
                raise v.VaultFileError("the vault file is missing: open a previous version")
            raise v.VaultFileError("there is no vault yet")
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
        return v.load(payload), file.digest, self._cipher.work_factor(file.blob) or 0

    def _start(
        self, epoch: int, passphrase: bytes, doc: v.VaultDoc, digest: str, work: int
    ) -> None:
        with self._state:
            if self._epoch != epoch:
                raise LockedError(_LOCKED)  # "Lock now" was pressed in the meantime
            if self._session is not None:
                self._session.wipe()
            self._session = _Session(bytearray(passphrase), doc, digest, work, self._now())
            self._closed.set()  # ends the watcher of the session before
            self._closed = threading.Event()
            if self._watch:
                threading.Thread(
                    target=self._watcher, args=(self._closed,), name="vault-idle", daemon=True
                ).start()

    def _watcher(self, closed: threading.Event) -> None:
        """Forget the data when the time is up, without waiting for the next request."""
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

    def create(self, passphrase: str) -> None:
        """A new, empty vault. Leaves it open."""
        secret = v.check_passphrase(passphrase)
        epoch = self._epoch_now()
        with self._one_at_a_time(), self._store.exclusive():
            if self._store.read() is not None:
                raise ConflictError("there is a vault already")
            if self._store.versions():
                raise ConflictError("there are previous versions of a vault: open one of them")
            doc = v.new_doc(new_id(), _save_id(), self._clock.now())
            digest, work = self._write(doc, secret, None, verify=True)
            self._start(epoch, secret, doc, digest, work)

    def unlock(self, passphrase: str) -> None:
        secret = v.normalise_passphrase(passphrase)
        epoch = self._epoch_now()
        with self._one_at_a_time():
            doc, digest, work = self._try_open(secret)
            self._start(epoch, secret, doc, digest, work)

    def change_passphrase(self, current: str, new: str) -> None:
        """Previous versions, backups and copies elsewhere still open with the old one."""
        secret = v.check_passphrase(new)
        old = v.normalise_passphrase(current)
        epoch = self._epoch_now()
        with self._one_at_a_time(), self._store.exclusive():
            doc, digest, _ = self._try_open(old)
            with self._state:
                s = self._alive()
                replaced = s is not None and s.digest != digest and not doc.follows(s.doc)
            if replaced:
                self.lock()
                raise LockedError(_REPLACED)
            doc = v.next_save(doc, _save_id(), self._clock.now())
            digest, work = self._write(doc, secret, digest, verify=True)
            self._start(epoch, secret, doc, digest, work)

    # --------------------------------------------------------- previous versions
    def versions(self) -> list[VaultVersion]:
        return self._store.versions()

    def open_version(self, name: str) -> None:
        """Make a previous version the current file (the current one is kept). Locks the vault."""
        with self._one_at_a_time():
            self._store.restore(name)
            self.lock()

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

    def delete(self, entry_id: str, base_revision: int) -> None:
        self._save(lambda d: v.delete_entry(d, entry_id, base_revision, self._clock.now()))

    def restore(self, entry_id: str) -> None:
        self._save(lambda d: v.restore_entry(d, entry_id, self._clock.now()))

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
            digest, s.work = self._write(new, passphrase, digest)
            self._remember(s, new, digest)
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
        self, doc: v.VaultDoc, passphrase: bytes, expected: str | None, *, verify: bool = False
    ) -> tuple[str, int]:
        blob = self._cipher.encrypt(v.dump(doc), passphrase, verify=verify)
        return self._store.write(blob, expected), self._cipher.work_factor(blob) or 0


def _save_id() -> str:
    return secrets.token_hex(8)
