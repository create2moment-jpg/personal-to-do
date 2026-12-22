"""Password lock for notes and boards: stored key material (never the password)."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from ppos.shared.errors import ValidationError

SEALED_PREFIX = "enc1:"  # marks an encrypted value
MIN_PASSWORD = 8
IDLE_CHOICES = (1, 5, 10, 15, 30, 60)  # minutes until it locks again


@dataclass
class LockKeys:
    kdf: dict[str, Any]  # how the password becomes a key
    salt: bytes
    wrapped: bytes
    recovery_salt: bytes
    recovery_wrapped: bytes
    created_at: datetime
    changed_at: datetime
    # How the recovery key becomes a key. Kept apart: a stronger setting can only be applied to the
    # secret that was just typed in. None: the same as ``kdf`` (locks made before B-079).
    recovery_kdf: dict[str, Any] | None = None
    idle_minutes: int = 10
    extra: dict[str, str] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if self.recovery_kdf is None:
            self.recovery_kdf = dict(self.kdf)
        if self.idle_minutes not in IDLE_CHOICES:
            raise ValidationError(f"lock after one of {', '.join(map(str, IDLE_CHOICES))} minutes")


def check_password(password: str) -> None:
    if len(password) < MIN_PASSWORD:
        raise ValidationError(f"use a password of at least {MIN_PASSWORD} characters")
    if len(password) > 1024:
        raise ValidationError("that password is too long")
