"""age files with a passphrase, for the vault (docs/specs/vault.md, sections 2 and 4)."""

from __future__ import annotations

import contextlib
import os
import re
import subprocess
import sys
from pathlib import Path

from ppos.domain.secrets_vault import (
    GOOD_WORK,
    MAX_WORK,
    VaultCostlyError,
    VaultFileError,
    WrongPassphraseError,
)
from ppos.infrastructure import age_worker as worker

MIN_WORK = 15  # an ordinary save is never weaker than this (GOOD_WORK is what it tries for)
TRIES = 3  # opening: pyrage refuses a good file when a busy moment distorts its measurement
SAVE_TRIES = 5  # saving: the same measurement decides how strong the file gets
TIMEOUT = 120  # seconds for one try: a second normally, much more on a very busy computer
LOST_TRIES = 2  # after so many timeouts say so, instead of trying for ten minutes
TOOK_TOO_LONG, NOT_STARTED = 1000, 1001  # next to the helper's own exit codes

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
    """Implements ``ports.VaultCipher``. ``cost_note``: a small file where this install remembers
    the highest cost it wrote or opened, so that a crafted file cannot ask for much more."""

    def __init__(self, cost_note: Path | None = None) -> None:
        self._note = cost_note

    def work_factor(self, blob: bytes) -> int | None:
        return work_factor(blob)

    def encrypt(self, data: bytes, passphrase: bytes, *, strong: bool = False) -> bytes:
        """``strong`` (a new vault or passphrase): refuse anything below ``GOOD_WORK``. Otherwise
        the best of a few tries: losing what was typed would be worse than a cheaper file."""
        best, best_work, lost = b"", 0, 0
        enough = GOOD_WORK if strong else MIN_WORK
        for _ in range(SAVE_TRIES):
            code, blob = self._run("encrypt-verified", passphrase, data)
            if code == TOOK_TOO_LONG:
                lost += 1
                if best_work >= enough or lost == LOST_TRIES:
                    break
                continue
            if code == worker.TOO_COSTLY:
                continue
            if code:
                raise VaultFileError(_explain(code))
            work = work_factor(blob) or 0
            if work > best_work:
                best, best_work = blob, work
            if best_work >= GOOD_WORK:
                break
        if best_work < enough:
            if lost == LOST_TRIES:
                raise VaultFileError(_explain(TOOK_TOO_LONG))
            raise VaultFileError(
                "this computer is too busy to encrypt safely: nothing was saved, try again"
            )
        self._remember(best_work)
        return best

    def decrypt(self, blob: bytes, passphrase: bytes, *, anyway: bool = False) -> bytes:
        """``anyway``: the person said that a file this costly is theirs."""
        work = work_factor(blob)
        if work is None:
            raise VaultFileError("this is not a vault file, or its first lines are damaged")
        if work > MAX_WORK:
            raise VaultFileError(
                "this file asks for more memory than any vault needs: it was not opened"
            )
        if work > self._limit() and not anyway:
            raise VaultCostlyError(work)
        code, out, lost = worker.TOO_COSTLY, b"", 0
        for _ in range(TRIES):
            code, out = self._run("decrypt", passphrase, blob)
            lost += code == TOOK_TOO_LONG
            if code not in (worker.TOO_COSTLY, TOOK_TOO_LONG) or lost == LOST_TRIES:
                break
        if code == worker.WRONG_PASSPHRASE:
            raise WrongPassphraseError("that passphrase does not open the vault")
        if code:
            raise VaultFileError(_explain(code))
        self._remember(work)  # it opened with the right passphrase, so it was the owner's
        return out

    # ------------------------------------------------------ the highest cost seen here
    def _seen(self) -> int:
        """0: nothing known yet (a new computer)."""
        with contextlib.suppress(OSError, ValueError):
            if self._note is not None:
                return int(self._note.read_text(encoding="ascii"))
        return 0

    def _limit(self) -> int:
        seen = self._seen()
        return min(MAX_WORK, seen + 2) if seen > 0 else MAX_WORK

    def _remember(self, work: int) -> None:
        if self._note is None or work <= self._seen():
            return
        with contextlib.suppress(OSError):  # only a brake: never a reason to fail a save
            self._note.parent.mkdir(parents=True, exist_ok=True)
            tmp = self._note.with_name(f"{self._note.name}.tmp")
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="ascii") as fh:
                fh.write(str(work))
            tmp.replace(self._note)

    def _run(self, op: str, passphrase: bytes, data: bytes) -> tuple[int, bytes]:
        # -I: no PYTHONPATH, user packages or current folder. The environment is not passed on.
        env = {k: v for k in ("SYSTEMROOT",) if (v := os.environ.get(k))}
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
            return TOOK_TOO_LONG, b""  # not raised further: the error can carry the output
        except OSError:
            return NOT_STARTED, b""
        return done.returncode, done.stdout


def _explain(code: int) -> str:
    if code == TOOK_TOO_LONG:
        return (
            "encrypting or decrypting took too long: nothing was changed. Try again when the "
            "computer is less busy"
        )
    if code == NOT_STARTED:
        return "the encryption helper could not be started: nothing was changed"
    if code == worker.DAMAGED:
        return "the vault file is damaged: open a previous version"
    if code == worker.NOT_VERIFIED:
        return "the encrypted vault could not be opened again: nothing was saved, try again"
    if code == worker.TOO_COSTLY:
        return "this computer is too slow or too busy to open the vault: try again in a moment"
    if code == worker.NO_LIBRARY:
        return "the package 'pyrage' is not installed: run the installer again"
    if code < 0 or code == 137:  # killed: on Linux nearly always memory
        return "there was not enough free memory for the vault: close some programs and try again"
    return "encrypting or decrypting failed: nothing was changed"
