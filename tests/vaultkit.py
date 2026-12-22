"""Helpers for the vault tests. All entries are made up."""

from __future__ import annotations

import hashlib
import os
import threading
from contextlib import suppress
from pathlib import Path

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from ppos.application.secrets_vault import SecretsVaultService, Window
from ppos.domain import secrets_vault as v
from ppos.infrastructure.age_cipher import work_factor
from ppos.infrastructure.vault_store import VaultStore
from ppos.shared.clock import FixedClock

PASS = "ferry-walnut-canyon-violin-tulip-spoon"
OTHER = "ladder-copper-wharf-cobalt-raisin-anchor"
MARK = "MARKER-51d9"
WAY_BACK = {
    "email": "sam.example@post.example",
    "questions": [
        {"question": "Where did the red boat lie?", "answer": "Behind the mill"},
        {"question": "Who fixed the clock?", "answer": "Tante Zoë"},
        {"question": "What was in the tin?", "answer": "14 buttons"},
    ],
}
POSIX = os.name == "posix"
HEAD = b"age-encryption.org/v1\n-> scrypt " + b"A" * 22 + b" 18\n" + b"A" * 43 + b"\n--- "
HEAD += b"A" * 43 + b"\n"


class QuickCipher:
    """Real encryption with a cheap key, behind the header of an age file."""

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.gate: threading.Event | None = None  # hold an operation until the test lets it go
        self.entered = threading.Event()

    def _wait(self, op: str) -> None:
        self.calls.append(op)
        self.entered.set()
        if self.gate is not None:
            assert self.gate.wait(10)

    def work_factor(self, blob: bytes) -> int | None:
        return work_factor(blob)

    def encrypt(self, data: bytes, passphrase: bytes, *, strong: bool = False) -> bytes:
        self._wait("strong" if strong else "encrypt")
        nonce = os.urandom(12)
        key = hashlib.sha256(passphrase).digest()
        return HEAD + nonce + AESGCM(key).encrypt(nonce, data, None)

    def decrypt(self, blob: bytes, passphrase: bytes, *, anyway: bool = False) -> bytes:
        self._wait("decrypt")
        if work_factor(blob) is None:
            raise v.VaultFileError("damaged")
        body = blob[len(HEAD) :]
        with suppress(InvalidTag, ValueError):
            return AESGCM(hashlib.sha256(passphrase).digest()).decrypt(body[:12], body[12:], None)
        raise v.WrongPassphraseError("wrong")


class Time:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


class OneWindow(SecretsVaultService):
    """The service as one window sees it: remembers its token and sends it along."""

    me = Window()

    def _took(self, token: str | None) -> str | None:
        self.me = Window(token)
        return token

    def create(self, *a, **kw):  # type: ignore[no-untyped-def]
        return self._took(super().create(*a, **kw))

    def unlock(self, *a, **kw):  # type: ignore[no-untyped-def]
        return self._took(super().unlock(*a, **{"window": self.me, **kw}))

    def change_passphrase(self, *a):  # type: ignore[no-untyped-def,override]
        return self._took(super().change_passphrase(self.me, *a))

    def status(self, window: Window | None = None):  # type: ignore[no-untyped-def,override]
        return super().status(window or self.me)


def _with_token(name: str):  # type: ignore[no-untyped-def]
    def call(self, *a, **kw):  # type: ignore[no-untyped-def]
        return getattr(SecretsVaultService, name)(self, self.me, *a, **kw)

    return call


for _name in (
    "versions", "entries", "entry", "reveal", "add", "update", "delete", "restore",
    "delete_forever", "set_idle_minutes",
):  # fmt: skip
    setattr(OneWindow, _name, _with_token(_name))


class Rig:
    def __init__(self, root: Path, clock: FixedClock) -> None:
        self.root, self.clock = root, clock
        self.time, self.cipher = Time(), QuickCipher()
        self.vault = self.another()
        self.file = root / "vault" / "vault.age"
        self.kept = root / "vault" / "versions"

    def another(self) -> OneWindow:
        """A second running copy of the app on the same data folder."""
        return OneWindow(VaultStore(self.root), self.cipher, self.clock, self.time, watch=False)

    def titles(self) -> list[str]:
        return sorted(e.title for e in self.vault.entries())


def login(title: str = "Shop", secret: str = "pw") -> v.Content:
    return v.Content(title=title, username="sam", secret=secret)


def add(vault: SecretsVaultService, entry_id: str, title: str = "Shop") -> None:
    vault.add(entry_id, v.EntryKind.LOGIN, login(title))
