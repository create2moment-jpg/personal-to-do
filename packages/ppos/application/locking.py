"""Password lock (R-030): one password unlocks every locked note and board.

The password is never stored. A random data key encrypts locked content; it
is kept wrapped by a key derived from the password and by a key derived from
a recovery key shown once at setup. Unlocking holds the data key in memory
only, and it is forgotten after a few idle minutes, on "Lock now" and when
the app stops. Without the password or the recovery key, locked content
cannot be read by anyone, including this app.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from typing import Any

from ppos.application.ports import LockCrypto, UnitOfWorkFactory
from ppos.domain.locks import IDLE_CHOICES, LockKeys, check_password
from ppos.shared.clock import Clock
from ppos.shared.errors import ConflictError, LockedError, TooManyAttemptsError, ValidationError

KDF = {"n": 2**15, "r": 8, "p": 1}
FREE_ATTEMPTS = 5  # then a growing wait between attempts
MAX_WAIT = 300.0


class LockService:
    def __init__(
        self,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        crypto: LockCrypto,
        monotonic: Callable[[], float] = time.monotonic,
        kdf: dict[str, int] | None = None,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._crypto = crypto
        self._now = monotonic
        self._kdf = kdf or KDF
        self._state = threading.Lock()
        self._key: bytes | None = None
        self._last_used = 0.0
        self._fails = 0
        self._wait_until = 0.0
        # Cached so checks made inside another unit of work never open a second one.
        keys = self._keys()
        self._configured = keys is not None
        self._idle = float((keys.idle_minutes if keys else 10) * 60)

    def reload(self) -> None:
        """Lock again and re-read the configuration (after the data was replaced by a restore)."""
        keys = self._keys()
        with self._state:
            self._key = None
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

    def seal(self, label: str, text: str) -> str:
        return self._crypto.seal(self.key(), label, text)

    def open(self, label: str, token: str) -> str:
        return self._crypto.open(self.key(), label, token)

    # --------------------------------------------------------------- set up
    def setup(self, password: str) -> str:
        """Create the lock; returns the recovery key (shown once). Leaves it unlocked."""
        check_password(password)
        if self._keys() is not None:
            raise ConflictError("a lock password is already set — change it instead")
        c = self._crypto
        data_key = c.random(32)
        recovery = c.recovery_key()
        salt, rsalt = c.random(16), c.random(16)
        now = self._clock.now()
        keys = LockKeys(
            kdf=dict(self._kdf),
            salt=salt,
            wrapped=c.wrap(c.derive(password, salt, self._kdf), data_key),
            recovery_salt=rsalt,
            recovery_wrapped=c.wrap(c.derive(_norm(recovery), rsalt, self._kdf), data_key),
            created_at=now,
            changed_at=now,
        )
        with self._uow() as uow:
            uow.lock_keys.put(keys)
            uow.audit.record("lock", "lock", "setup")
            uow.commit()
        with self._state:
            self._key, self._last_used = data_key, self._now()
            self._configured, self._idle = True, float(keys.idle_minutes * 60)
        return recovery

    def _unwrap(self, keys: LockKeys, password: str | None, recovery_key: str | None) -> bytes:
        with self._state:
            wait = self._wait_until - self._now()
            if wait > 0:
                raise TooManyAttemptsError(
                    f"too many wrong attempts — try again in {int(wait) + 1} s"
                )
        c = self._crypto
        if recovery_key:
            key = c.unwrap(
                c.derive(_norm(recovery_key), keys.recovery_salt, keys.kdf), keys.recovery_wrapped
            )
        elif password:
            key = c.unwrap(c.derive(password, keys.salt, keys.kdf), keys.wrapped)
        else:
            raise ValidationError("enter your password")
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
        keys = self._keys()
        if keys is None:
            raise ValidationError("no lock password is set yet")
        key = self._unwrap(keys, password, recovery_key)
        with self._state:
            self._key, self._last_used = key, self._now()

    def lock(self) -> None:
        with self._state:
            self._key = None

    def change_password(
        self, new_password: str, current: str | None = None, recovery_key: str | None = None
    ) -> None:
        """Re-wrap the data key under a new password (with the old one or the recovery key)."""
        check_password(new_password)
        keys = self._keys()
        if keys is None:
            raise ValidationError("no lock password is set yet")
        key = self._unwrap(keys, current, recovery_key)
        c = self._crypto
        keys.salt = c.random(16)
        keys.kdf = dict(self._kdf)
        keys.wrapped = c.wrap(c.derive(new_password, keys.salt, keys.kdf), key)
        keys.changed_at = self._clock.now()
        with self._uow() as uow:
            uow.lock_keys.put(keys)
            uow.audit.record("lock", "lock", "change_password")
            uow.commit()
        with self._state:
            self._key, self._last_used = key, self._now()

    def set_idle_minutes(self, minutes: int) -> None:
        keys = self._keys()
        if keys is None:
            raise ValidationError("no lock password is set yet")
        keys.idle_minutes = minutes
        LockKeys.__post_init__(keys)
        with self._uow() as uow:
            uow.lock_keys.put(keys)
            uow.commit()
        with self._state:
            self._idle = float(minutes * 60)


def _norm(recovery_key: str) -> str:
    return "".join(ch for ch in recovery_key.upper() if ch.isalnum())
