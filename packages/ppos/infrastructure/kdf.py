"""Turning a password into a key: one place for the cost settings and their limits (B-079).

New keys use Argon2id. The settings are stored next to whatever they protect (the lock's row, a
backup's header), so data made with older settings stays readable and the settings can be raised
again later. What is read back is checked against upper limits first: a manipulated file or row
must not be able to ask for all the memory of the computer, or for an hour of computing.
"""

from __future__ import annotations

import hashlib
import threading
from typing import Any

from cryptography.exceptions import UnsupportedAlgorithm
from cryptography.hazmat.primitives.kdf.argon2 import Argon2id

from ppos.shared.errors import KdfError, KdfUnavailableError

ARGON2ID = "argon2id"
# Unlocking happens many times a day and must feel instant; a backup is opened rarely, but its file
# may lie on a lost USB stick or in a cloud folder for years, so guessing costs twice the memory.
# OWASP's minimum for Argon2id is 19 MiB with 2 passes. Measurements: docs/adr/0006.
LOCK_KDF: dict[str, Any] = {"alg": ARGON2ID, "memory_kib": 128 * 1024, "iterations": 3, "lanes": 4}
BACKUP_KDF: dict[str, Any] = {
    "alg": ARGON2ID,
    "memory_kib": 256 * 1024,
    "iterations": 3,
    "lanes": 4,
}

MAX_MEMORY_KIB = 512 * 1024
MAX_ITERATIONS = 10
MAX_LANES = 16
MAX_SCRYPT_BYTES = 256 * 1024 * 1024
MAX_SCRYPT_P = 4
MIN_SALT = 8

# One derivation at a time: ten requests in parallel must not take ten times the memory.
_one_at_a_time = threading.Lock()


def _int(params: dict[str, Any], name: str, low: int, high: int) -> int:
    value = params.get(name)
    if type(value) is not int or not low <= value <= high:
        raise KdfError("the stored password settings are damaged or not supported")
    return value


def derive(secret: bytes, salt: bytes, params: dict[str, Any]) -> bytes:
    """A 256-bit key. Raises ``KdfError`` for settings outside the limits, before using them.

    Settings without ``alg`` are the scrypt ones (``n``, ``r``, ``p``) used before Argon2id.
    """
    if len(salt) < MIN_SALT:
        raise KdfError("the stored password settings are damaged or not supported")
    if "alg" not in params:
        n = _int(params, "n", 2, MAX_SCRYPT_BYTES // 128)
        r = _int(params, "r", 1, 32)
        p = _int(params, "p", 1, MAX_SCRYPT_P)
        if n & (n - 1) or 128 * n * r > MAX_SCRYPT_BYTES:
            raise KdfError("the stored password settings are damaged or not supported")
        with _one_at_a_time:
            return hashlib.scrypt(
                secret, salt=salt, n=n, r=r, p=p, maxmem=MAX_SCRYPT_BYTES + 2**20 * 8, dklen=32
            )
    if params["alg"] != ARGON2ID:
        raise KdfError("the stored password settings are damaged or not supported")
    lanes = _int(params, "lanes", 1, MAX_LANES)
    memory = _int(params, "memory_kib", 8 * lanes, MAX_MEMORY_KIB)
    iterations = _int(params, "iterations", 1, MAX_ITERATIONS)
    try:
        with _one_at_a_time:
            return Argon2id(
                salt=salt, length=32, iterations=iterations, lanes=lanes, memory_cost=memory
            ).derive(secret)
    except UnsupportedAlgorithm as exc:
        raise KdfUnavailableError(
            "this Python's cryptography package has no Argon2id; reinstall Personal OS "
            "with its installer, which brings the right version"
        ) from exc
    except MemoryError as exc:
        raise KdfUnavailableError("there is not enough free memory to check the password") from exc


def is_weaker(params: dict[str, Any], than: dict[str, Any]) -> bool:
    """Should a key made with ``params`` be made again with ``than``? Never a step down: a copy
    of the data that came from a newer version with higher settings keeps them."""

    def rank(p: dict[str, Any]) -> tuple[int, int]:
        if p.get("alg") == ARGON2ID:
            return 1, int(p["memory_kib"]) * int(p["iterations"])
        return 0, int(p["n"]) * int(p["r"]) * int(p["p"])

    return rank(params) < rank(than)
