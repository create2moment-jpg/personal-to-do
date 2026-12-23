"""Crypto for locked notes and boards (AES-256-GCM, keys from Argon2id; older locks: scrypt).

A random 256-bit data key encrypts the content. It is stored only wrapped:
once by a key derived from the password, once by a key derived from the
recovery key. Changing the password re-wraps the data key; content is not
re-encrypted. Each sealed value binds an "associated data" label (for
example ``note:<id>``), so ciphertext cannot be moved to another record.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import os
import secrets
from typing import Any

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from ppos.domain.locks import SEALED_PREFIX
from ppos.infrastructure import kdf
from ppos.shared.errors import LockedError

_RK_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # no 0/O, 1/I


_FILE_MAGIC = b"PPOSENC1"


class AesGcmLockCrypto:
    """Implements ``ports.LockCrypto``."""

    def random(self, n: int) -> bytes:
        return os.urandom(n)

    def default_kdf(self) -> dict[str, Any]:
        return dict(kdf.LOCK_KDF)

    def is_weaker(self, params: dict[str, Any], than: dict[str, Any]) -> bool:
        return kdf.is_weaker(params, than)

    def derive(self, secret: str, salt: bytes, params: dict[str, Any]) -> bytes:
        return kdf.derive(secret.encode(), salt, params)

    def wrap(self, kek: bytes, key: bytes) -> bytes:
        nonce = os.urandom(12)
        return nonce + AESGCM(kek).encrypt(nonce, key, b"ppos-lock-key")

    def unwrap(self, kek: bytes, blob: bytes) -> bytes | None:
        try:
            return AESGCM(kek).decrypt(blob[:12], blob[12:], b"ppos-lock-key")
        except (InvalidTag, ValueError):
            return None

    def seal(self, key: bytes, label: str, text: str) -> str:
        nonce = os.urandom(12)
        ct = AESGCM(key).encrypt(nonce, text.encode(), label.encode())
        return SEALED_PREFIX + base64.b64encode(nonce + ct).decode()

    def open(self, key: bytes, label: str, token: str) -> str:
        if not token.startswith(SEALED_PREFIX):
            return token  # not sealed (e.g. empty text)
        raw = base64.b64decode(token[len(SEALED_PREFIX) :])
        try:
            return AESGCM(key).decrypt(raw[:12], raw[12:], label.encode()).decode()
        except (InvalidTag, ValueError) as exc:
            raise LockedError("this locked content could not be decrypted (damaged?)") from exc

    def hidden_name(self, key: bytes, text: str) -> str:
        own = hmac.new(key, b"ppos-hidden-names", hashlib.sha256).digest()  # a key of its own
        return hmac.new(own, text.encode(), hashlib.sha256).hexdigest()

    def seal_bytes(self, key: bytes, label: str, data: bytes) -> bytes:
        nonce = os.urandom(12)
        return _FILE_MAGIC + nonce + AESGCM(key).encrypt(nonce, data, label.encode())

    def open_bytes(self, key: bytes, label: str, blob: bytes) -> bytes:
        n = len(_FILE_MAGIC)
        try:
            if blob[:n] != _FILE_MAGIC:
                raise ValueError("not one of our files")
            return AESGCM(key).decrypt(blob[n : n + 12], blob[n + 12 :], label.encode())
        except (InvalidTag, ValueError) as exc:
            raise LockedError("this locked content could not be decrypted (damaged?)") from exc

    def recovery_key(self) -> str:
        """25 characters in 5 groups (~125 bits), easy to write down."""
        chars = "".join(secrets.choice(_RK_ALPHABET) for _ in range(25))
        return "-".join(chars[i : i + 5] for i in range(0, 25, 5))
