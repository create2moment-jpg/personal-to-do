"""Child process that runs one age operation (started by ``age_cipher.py``, never imported).

``pyrage`` stops every Python thread while it derives the key (about a second) and needs up to a
gigabyte. Here that hurts nobody, and the memory is given back when the process ends.

In (stdin): 4 bytes length, the passphrase, the data. Out (stdout): the result. Errors are exit
codes only: no text, so nothing secret can end up in a log.
"""

from __future__ import annotations

import contextlib
import sys

WRONG_PASSPHRASE = 10
DAMAGED = 11
TOO_COSTLY = 12
FAILED = 13
NO_LIBRARY = 14
NOT_VERIFIED = 15


def _protect() -> None:
    """Before any secret arrives: end this process first when memory runs out (not the server or
    the desktop), no core dumps, and no reading of its memory by other programs of the user.
    (A copy of ``process_guard``: this file runs alone, without the app's packages.)"""
    with contextlib.suppress(OSError), open("/proc/self/oom_score_adj", "w") as fh:  # noqa: PTH123
        fh.write("1000")
    with contextlib.suppress(ImportError, OSError, ValueError):
        import resource

        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    if sys.platform == "linux":
        with contextlib.suppress(ImportError, OSError, AttributeError):
            import ctypes

            ctypes.CDLL(None).prctl(4, 0, 0, 0, 0)  # PR_SET_DUMPABLE


def run(op: str, passphrase: str, data: bytes) -> tuple[int, bytes]:
    try:
        from pyrage import DecryptError
        from pyrage import passphrase as age
    except ImportError:
        return NO_LIBRARY, b""
    try:
        if op == "decrypt":
            return 0, bytes(age.decrypt(data, passphrase))
        if op != "encrypt-verified":  # there is no way to encrypt without checking
            return FAILED, b""
        out = bytes(age.encrypt(data, passphrase))
        return (0, out) if bytes(age.decrypt(out, passphrase)) == data else (NOT_VERIFIED, b"")
    except DecryptError as exc:
        text = str(exc)
        if "xcessive" in text:
            return TOO_COSTLY, b""
        return (WRONG_PASSPHRASE if text == "Decryption failed" else DAMAGED), b""
    except Exception:
        return FAILED, b""


def main() -> int:
    _protect()
    raw = sys.stdin.buffer.read()
    size = int.from_bytes(raw[:4], "big")
    code, out = run(sys.argv[1], raw[4 : 4 + size].decode(), raw[4 + size :])
    sys.stdout.buffer.write(out)
    sys.stdout.buffer.flush()
    return code


if __name__ == "__main__":
    sys.exit(main())
