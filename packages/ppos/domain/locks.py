"""Password lock for notes and boards: stored key material (never the password)."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime

from ppos.shared.errors import ValidationError

SEALED_PREFIX = "enc1:"  # marks an encrypted value
MIN_PASSWORD = 8
IDLE_CHOICES = (1, 5, 10, 15, 30, 60)  # minutes until it locks again


@dataclass
class LockKeys:
    kdf: dict[str, int]
    salt: bytes
    wrapped: bytes
    recovery_salt: bytes
    recovery_wrapped: bytes
    created_at: datetime
    changed_at: datetime
    idle_minutes: int = 10
    extra: dict[str, str] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if self.idle_minutes not in IDLE_CHOICES:
            raise ValidationError(f"lock after one of {', '.join(map(str, IDLE_CHOICES))} minutes")


def check_password(password: str) -> None:
    if len(password) < MIN_PASSWORD:
        raise ValidationError(f"use a password of at least {MIN_PASSWORD} characters")
    if len(password) > 1024:
        raise ValidationError("that password is too long")
