"""Password lock (R-030): one password unlocks every locked note and board.

The password is never stored. A random data key encrypts locked content; it
is kept wrapped by a key derived from the password and by a key derived from
a recovery key shown once at setup. Unlocking holds the data key in memory
only, and it is forgotten after a few idle minutes, on "Lock now" and when
the app stops. Without the password or the recovery key, locked content
cannot be read by anyone, including this app.

How much work it takes to turn a password into a key is stored with the lock (B-079). A lock made
with a weaker setting is made stronger at the next successful unlock, when the password is known:
the same data key is wrapped again and one database row is replaced in one transaction. Content
is not touched, and a crash at any moment leaves the old row or the new one, both complete.

Everything that is encrypted is encrypted here, and only with a key that belongs to the lock stored
in the data as it is now: the data can be restored from outside while the key is held, and what is
sealed with the key of another lock cannot be read by anyone.
"""

from __future__ import annotations

import hashlib
import json
import logging
import threading
import time
from collections.abc import Callable
from dataclasses import replace
from typing import Any

from ppos.application.ports import LockCrypto, LockReader, UnitOfWork, UnitOfWorkFactory
from ppos.domain.locks import IDLE_CHOICES, LockKeys, check_password
from ppos.shared.clock import Clock
from ppos.shared.errors import (
    ConflictError,
    KdfError,
    LockedError,
    TooManyAttemptsError,
    ValidationError,
)

log = logging.getLogger("ppos.lock")
FREE_ATTEMPTS = 5  # then a growing wait between attempts
MAX_WAIT = 300.0


def _checkpoint(step: str) -> None:
    """A boundary between two steps of an upgrade. Tests stop the process here."""


class LockService:
    def __init__(
        self,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        crypto: LockCrypto,
        monotonic: Callable[[], float] = time.monotonic,
        kdf: dict[str, Any] | None = None,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._crypto = crypto
        self._now = monotonic
        self._kdf = kdf or crypto.default_kdf()
        self.on_unlocked: Callable[[], object] = lambda: None  # must be quick, never raises
        self._state = threading.Lock()
        # Checking a password and replacing the wrapped keys: one request at a time, so parallel
        # guesses cannot get past the wait, and an upgrade cannot undo a password change.
        self._keys_lock = threading.Lock()
        self._key: bytes | None = None
        # which key each stored row of the lock wraps, as far as seen here: row -> hash of the key
        self._known: dict[bytes, bytes] = {}
        self._last_used = 0.0
        self._fails = 0
        self._wait_until = 0.0
        # Cached so checks made inside another unit of work never open a second one.
        keys = self._keys()
        self._configured = keys is not None
        self._idle = float((keys.idle_minutes if keys else 10) * 60)

    def reload(self) -> None:
        """Lock again and re-read the configuration (after the data was replaced by a restore)."""
        self.lock()  # first: reading may fail
        keys = self._keys()
        with self._state:
            self._configured = keys is not None
            self._idle = float((keys.idle_minutes if keys else 10) * 60)

    # ---------------------------------------------------------------- status
    def _keys(self) -> LockKeys | None:
        with self._uow.read() as uow:
            return uow.lock_keys.get()

    def _idle_seconds(self) -> float:
        return self._idle

    def _alive(self) -> bool:
        """Is the key held and not idle for too long? (call with the state lock held)"""
        if self._key is None:
            return False
        if self._now() - self._last_used > self._idle_seconds():
            self._key = None
            return False
        return True

    def status(self) -> dict[str, Any]:
        keys = self._keys()
        with self._state:
            unlocked = self._alive()
            left = max(0, int(self._idle_seconds() - (self._now() - self._last_used)))
        return {
            "configured": keys is not None,
            "unlocked": unlocked,
            "seconds_left": left if unlocked else 0,
            "idle_minutes": keys.idle_minutes if keys else 10,
            "idle_choices": list(IDLE_CHOICES),
        }

    def is_unlocked(self) -> bool:
        with self._state:
            return self._alive()

    def used(self) -> None:
        """Count a person's use as activity; a lock that has closed stays closed."""
        with self._state:
            if self._alive():
                self._last_used = self._now()

    def key(self) -> bytes:
        """The data key, for a request that reads or changes locked content."""
        with self._state:
            if not self._alive():
                if not self._configured:
                    raise LockedError("set a lock password first (Settings → Lock)")
                raise LockedError("locked — enter your password to open it")
            self._last_used = self._now()  # activity keeps it unlocked
            assert self._key is not None
            return self._key

    def key_if_open(self) -> bytes | None:
        """The data key, or None. For work in the background: it does not count as activity."""
        with self._state:
            return self._key if self._alive() else None

    @property
    def crypto(self) -> LockReader:
        """What reads with a key. To encrypt, use ``seal`` and ``seal_bytes``."""
        return self._crypto

    def seal(
        self, label: str, text: str, uow: UnitOfWork | None = None, key: bytes | None = None
    ) -> str:
        return self._crypto.seal(self._checked(uow, key), label, text)

    def seal_bytes(
        self, label: str, data: bytes, uow: UnitOfWork | None = None, key: bytes | None = None
    ) -> bytes:
        return self._crypto.seal_bytes(self._checked(uow, key), label, data)

    def fits(self, uow: UnitOfWork, key: bytes) -> bool:
        """Is this the key of the lock that is stored in the data this unit reads?"""
        stored = uow.lock_keys.get()
        return stored is not None and self._known.get(_row(stored)) == _digest(key)

    def _checked(self, uow: UnitOfWork | None, key: bytes | None) -> bytes:
        """The key to encrypt with (``key``: one the caller holds already, for work that does not
        count as activity), proven to be the stored lock's. A unit that writes holds the database
        from its start, so it is compared once in it. On another lock the key is dropped."""
        if key is None:
            key = self.key()
        if uow is not None and uow.lock_keys.checked == key:
            return key
        if uow is None:
            with self._uow.read() as own:
                stored = own.lock_keys.get()
        else:
            stored = uow.lock_keys.get()
        if stored is None or self._known.get(_row(stored)) != _digest(key):
            with self._state:
                if self._key == key:
                    self._key = None
                self._configured = stored is not None
            if stored is None:
                raise LockedError("set a lock password first (Settings → Lock)")
            raise LockedError("the lock of this data was changed — enter its password")
        if uow is not None and not uow.read_only:
            uow.lock_keys.checked = key
        return key

    def _learn(self, keys: LockKeys, key: bytes) -> None:
        """``keys``, a row of the lock, wraps ``key``."""
        self._known[_row(keys)] = _digest(key)

    def open(self, label: str, token: str) -> str:
        return self._crypto.open(self.key(), label, token)

    # --------------------------------------------------------------- set up
    def setup(self, password: str) -> str:
        """Create the lock; returns the recovery key (shown once). Leaves it unlocked."""
        check_password(password)
        with self._keys_lock:
            if self._keys() is not None:
                raise ConflictError("a lock password is already set — change it instead")
            c = self._crypto
            data_key = c.random(32)
            recovery = c.recovery_key()
            salt, kdf, wrapped = self._wrapped(password, data_key)
            rsalt, rkdf, rwrapped = self._wrapped(_norm(recovery), data_key)
            now = self._clock.now()
            keys = LockKeys(
                kdf=kdf,
                salt=salt,
                wrapped=wrapped,
                recovery_kdf=rkdf,
                recovery_salt=rsalt,
                recovery_wrapped=rwrapped,
                created_at=now,
                changed_at=now,
            )
            with self._uow() as uow:
                if uow.lock_keys.get() is not None:  # set in another process meanwhile
                    raise ConflictError("a lock password is already set — change it instead")
                self._learn(keys, data_key)  # before it can be read by another request
                uow.lock_keys.put(keys)
                uow.audit.record("lock", "lock", "setup")
                uow.commit()
        with self._state:
            self._key, self._last_used = data_key, self._now()
            self._configured, self._idle = True, float(keys.idle_minutes * 60)
        return recovery

    def _wrapped(self, secret: str, data_key: bytes) -> tuple[bytes, dict[str, Any], bytes]:
        """``(salt, settings, wrapped data key)`` under the current settings, proven to open again
        with nothing but the secret and what will be stored."""
        c = self._crypto
        salt, kdf = c.random(16), dict(self._kdf)
        wrapped = c.wrap(c.derive(secret, salt, kdf), data_key)
        if c.unwrap(c.derive(secret, salt, kdf), wrapped) != data_key:
            raise LockedError("the new key could not be checked, so nothing was changed")
        return salt, kdf, wrapped

    def _replace(self, seen: LockKeys, new: LockKeys, action: str) -> None:
        """Store ``new`` in place of ``seen``, in one transaction, only if ``seen`` is still what is
        stored (another process may have changed the password while this one was computing)."""
        with self._uow() as uow:
            current = uow.lock_keys.get()
            if current is None or _secrets(current) != _secrets(seen):
                raise ConflictError("the lock password was changed elsewhere — try again")
            # before the commit: whoever reads the new row right after it may seal under it
            if (digest := self._known.get(_row(seen))) is not None:
                self._known[_row(new)] = digest
            uow.lock_keys.put(replace(new, idle_minutes=current.idle_minutes))
            stored = uow.lock_keys.get()
            if stored is None or _secrets(stored) != _secrets(new):
                raise LockedError("the new key was not stored correctly, so nothing was changed")
            uow.audit.record("lock", "lock", action)
            _checkpoint("written")
            uow.commit()

    def _strengthen(self, keys: LockKeys, key: bytes, secret: str, recovery: bool) -> None:
        """Wrap the data key again if the secret just typed is protected by a weaker setting.

        Best effort: whatever goes wrong here (a full disk, a busy database), the person is in,
        the old row still works, and the next unlock tries again.
        """
        used = keys.recovery_kdf if recovery else keys.kdf
        try:
            if not self._crypto.is_weaker(used or {}, self._kdf):
                return
            _checkpoint("before")
            salt, kdf, wrapped = self._wrapped(secret, key)
            _checkpoint("derived")
            new = (
                replace(keys, recovery_salt=salt, recovery_kdf=kdf, recovery_wrapped=wrapped)
                if recovery
                else replace(keys, salt=salt, kdf=kdf, wrapped=wrapped)
            )
            self._replace(keys, new, "strengthen")
            _checkpoint("committed")
        except Exception:
            log.warning("the lock keeps its older password setting for now", exc_info=True)

    def _unwrap(self, keys: LockKeys, password: str | None, recovery_key: str | None) -> bytes:
        with self._state:
            wait = self._wait_until - self._now()
            if wait > 0:
                raise TooManyAttemptsError(
                    f"too many wrong attempts — try again in {int(wait) + 1} s"
                )
        c = self._crypto
        try:
            if recovery_key:
                kek = c.derive(_norm(recovery_key), keys.recovery_salt, keys.recovery_kdf or {})
                key = c.unwrap(kek, keys.recovery_wrapped)
            elif password:
                key = c.unwrap(c.derive(password, keys.salt, keys.kdf), keys.wrapped)
            else:
                raise ValidationError("enter your password")
        except KdfError as exc:
            other = "your password" if recovery_key else "your recovery key"
            raise KdfError(
                f"The lock cannot be opened this way: {exc}. Nothing was changed. "
                f"Try {other}, or restore a backup from before the damage."
            ) from exc
        with self._state:
            if key is None:
                self._fails += 1
                if self._fails >= FREE_ATTEMPTS:
                    self._wait_until = self._now() + min(
                        MAX_WAIT, 2.0 ** (self._fails - FREE_ATTEMPTS + 1)
                    )
                raise ValidationError(
                    "wrong password" if not recovery_key else "wrong recovery key"
                )
            self._fails = 0
            return key

    def unlock(self, password: str | None = None, recovery_key: str | None = None) -> None:
        with self._keys_lock:
            keys = self._keys()
            if keys is None:
                raise ValidationError("no lock password is set yet")
            key = self._unwrap(keys, password, recovery_key)
            self._learn(keys, key)
            secret = _norm(recovery_key) if recovery_key else password or ""
            self._strengthen(keys, key, secret, bool(recovery_key))
        with self._state:
            self._key, self._last_used = key, self._now()
        self.on_unlocked()

    def lock(self) -> None:
        with self._state:
            self._key = None

    def change_password(
        self, new_password: str, current: str | None = None, recovery_key: str | None = None
    ) -> None:
        """Re-wrap the data key under a new password (with the old one or the recovery key)."""
        check_password(new_password)
        with self._keys_lock:
            keys = self._keys()
            if keys is None:
                raise ValidationError("no lock password is set yet")
            key = self._unwrap(keys, current, recovery_key)
            self._learn(keys, key)
            salt, kdf, wrapped = self._wrapped(new_password, key)
            new = replace(keys, salt=salt, kdf=kdf, wrapped=wrapped, changed_at=self._clock.now())
            self._replace(keys, new, "change_password")
        with self._state:
            self._key, self._last_used = key, self._now()
        self.on_unlocked()

    def set_idle_minutes(self, minutes: int) -> None:
        keys = self._keys()
        if keys is None:
            raise ValidationError("no lock password is set yet")
        replace(keys, idle_minutes=minutes)  # validates
        with self._uow() as uow:
            uow.lock_keys.set_idle_minutes(minutes)  # only this: never writes old keys back
            uow.commit()
        with self._state:
            self._idle = float(minutes * 60)


def _norm(recovery_key: str) -> str:
    return "".join(ch for ch in recovery_key.upper() if ch.isalnum())


def _digest(key: bytes) -> bytes:
    return hashlib.sha256(key).digest()


def _row(k: LockKeys) -> bytes:
    """Names what a stored row wraps the key with."""
    return _digest(json.dumps(_secrets(k), sort_keys=True, default=bytes.hex).encode())


def _secrets(k: LockKeys) -> tuple[Any, ...]:
    return (k.kdf, k.salt, k.wrapped, k.recovery_kdf, k.recovery_salt, k.recovery_wrapped)
