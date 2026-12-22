"""age files with a passphrase, for the vault (docs/specs/vault.md, sections 2 and 4)."""

from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path

from ppos.domain.secrets_vault import VaultFileError, WrongPassphraseError
from ppos.infrastructure import age_worker as worker

GOOD_WORK = 18  # log2 N: age's own default (256 MB per guess). Below it, try again
MIN_WORK = 15  # never save below this
MAX_WORK = 22  # never open above this (4 GB): a crafted file could stop the computer
TRIES = 3  # pyrage picks the cost from one tiny measurement, which a busy moment distorts
TIMEOUT = 180

_B64 = rb"[A-Za-z0-9+/]"
_HEADER = re.compile(
    rb"age-encryption\.org/v1\n-> scrypt " + _B64 + rb"{22} ([1-9][0-9]?)\n"
    + _B64 + rb"{43}\n--- " + _B64 + rb"{43}\n"
)  # fmt: skip


def work_factor(blob: bytes) -> int | None:
    """log2 of the scrypt cost, or None when this is not an age file locked by one passphrase."""
    found = _HEADER.match(blob)
    return int(found.group(1)) if found else None


class AgeCipher:
    """Implements ``ports.VaultCipher``."""

    def work_factor(self, blob: bytes) -> int | None:
        return work_factor(blob)

    def encrypt(self, data: bytes, passphrase: bytes, *, verify: bool = False) -> bytes:
        best, best_work = b"", 0
        for _ in range(TRIES):
            code, blob = self._run("encrypt-verified" if verify else "encrypt", passphrase, data)
            if code == worker.TOO_COSTLY:
                continue
            if code:
                raise VaultFileError(_explain(code))
            work = work_factor(blob) or 0
            if work > best_work:
                best, best_work = blob, work
            if best_work >= GOOD_WORK:
                break
        if best_work < MIN_WORK:
            raise VaultFileError(
                "this computer is too busy to encrypt safely: nothing was saved, try again"
            )
        return best

    def decrypt(self, blob: bytes, passphrase: bytes) -> bytes:
        work = work_factor(blob)
        if work is None:
            raise VaultFileError("this is not a vault file, or its first lines are damaged")
        if work > MAX_WORK:
            raise VaultFileError("this file asks for far too much memory: it was not opened")
        code, out = worker.TOO_COSTLY, b""
        for _ in range(TRIES):
            code, out = self._run("decrypt", passphrase, blob)
            if code != worker.TOO_COSTLY:
                break
        if code == worker.WRONG_PASSPHRASE:
            raise WrongPassphraseError("that passphrase does not open the vault")
        if code:
            raise VaultFileError(_explain(code))
        return out

    def _run(self, op: str, passphrase: bytes, data: bytes) -> tuple[int, bytes]:
        # -I: no PYTHONPATH, user packages or current folder. The environment is not passed on.
        env = {k: v for k in ("SYSTEMROOT",) if (v := os.environ.get(k))}
        problem = ""
        try:
            done = subprocess.run(  # noqa: S603 - our own interpreter and file, no shell
                [sys.executable, "-I", str(Path(worker.__file__).resolve()), op],
                input=len(passphrase).to_bytes(4, "big") + passphrase + data,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=TIMEOUT,
                env=env,
                check=False,
            )
        except subprocess.TimeoutExpired:
            problem = "encrypting took too long: nothing was changed, try again"
        except OSError:
            problem = "the encryption helper could not be started: nothing was changed"
        if problem:  # outside the handler: a timeout error can carry the output
            raise VaultFileError(problem)
        return done.returncode, done.stdout


def _explain(code: int) -> str:
    if code == worker.DAMAGED:
        return "the vault file is damaged: open a previous version"
    if code == worker.TOO_COSTLY:
        return "this computer is too slow or too busy to open the vault: try again in a moment"
    if code == worker.NO_LIBRARY:
        return "the package 'pyrage' is not installed: run the installer again"
    if code < 0 or code == 137:  # killed: on Linux nearly always memory
        return "there was not enough free memory for the vault: close some programs and try again"
    return "encrypting or decrypting failed: nothing was changed"
