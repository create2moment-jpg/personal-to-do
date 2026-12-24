"""Local tools (speech, OCR): input on standard input, so nothing is written for it, a small
environment, a limit on what they may say, and an end when nobody waits any more."""

from __future__ import annotations

import contextlib
import os
import signal
import subprocess
import threading
import time
from collections.abc import Callable, Mapping
from typing import IO

OUTPUT_LIMIT = 1024 * 1024  # of standard output, and of standard error

# What a tool may see of the app's environment: enough to find its libraries, a GPU and its
# language data. No setting of the app, and no token or key of anything, is handed on.
_KEPT = frozenset(
    {
        "PATH", "HOME", "TMPDIR", "TEMP", "TMP", "LANG", "LANGUAGE",
        "USERPROFILE", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "PATHEXT",
        "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH", "DYLD_FALLBACK_LIBRARY_PATH",
        "TESSDATA_PREFIX", "VK_ICD_FILENAMES",
    }
)  # fmt: skip
_KEPT_STARTS = ("LC_", "CUDA_", "NVIDIA_", "HIP_", "ROCR_", "HSA_", "GGML_", "OMP_")

SHUTTING_DOWN = threading.Event()  # set when the app is told to end
_live: set[subprocess.Popen[bytes]] = set()


class StoppedError(Exception):
    """``stop`` said so while the tool was running; it has been killed."""


class TooMuchOutputError(Exception):
    """The tool wrote more than the limit; it has been killed."""


def tool_env(defaults: Mapping[str, str] | None = None) -> dict[str, str]:
    kept = {k: v for k, v in os.environ.items() if k in _KEPT or k.startswith(_KEPT_STARTS)}
    return {**(defaults or {}), **kept}


def kill(proc: subprocess.Popen[bytes]) -> None:
    """The tool and whatever it started (it has its own process group)."""
    if os.name == "posix":
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(proc.pid, signal.SIGKILL)
    proc.kill()


def watch(proc: subprocess.Popen[bytes]) -> None:
    """A tool that stays running (the speech engine) is also ended with the app."""
    _live.add(proc)


def forget(proc: subprocess.Popen[bytes]) -> None:
    _live.discard(proc)


def stop_all() -> None:
    """End every tool still running (the app is ending)."""
    for proc in list(_live):
        kill(proc)


def _feed(pipe: IO[bytes], data: bytes) -> None:
    try:
        pipe.write(data)
        pipe.close()
    except (OSError, ValueError):
        pass  # the tool ended without reading all of it


def _drain(pipe: IO[bytes], into: bytearray, limit: int, full: threading.Event) -> None:
    try:
        while chunk := pipe.read(65536):
            if len(into) + len(chunk) > limit:
                full.set()
                return
            into.extend(chunk)
    except (OSError, ValueError):
        pass


def run_piped(
    args: list[str],
    data: bytes,
    *,
    timeout: float,
    stop: Callable[[], bool] = lambda: False,
    env: Mapping[str, str] | None = None,
    limit: int = OUTPUT_LIMIT,
) -> tuple[int, str, str]:
    """(exit code, stdout, stderr). ``env``: values for what the owner's environment does not set.
    Raises OSError, TimeoutError, StoppedError or TooMuchOutputError. No shell."""
    deadline = time.monotonic() + timeout

    def stopped() -> bool:
        return SHUTTING_DOWN.is_set() or stop()

    if stopped():
        raise StoppedError
    proc = subprocess.Popen(  # noqa: S603 - fixed argument list
        args,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=tool_env(env),
        start_new_session=os.name == "posix",
    )
    _live.add(proc)
    out, err, full = bytearray(), bytearray(), threading.Event()
    assert proc.stdin and proc.stdout and proc.stderr
    threads = [
        threading.Thread(target=_feed, args=(proc.stdin, data), daemon=True),
        threading.Thread(target=_drain, args=(proc.stdout, out, limit, full), daemon=True),
        threading.Thread(target=_drain, args=(proc.stderr, err, limit, full), daemon=True),
    ]
    try:
        for t in threads:
            t.start()
        while proc.poll() is None:
            if stopped():
                raise StoppedError
            if full.is_set():
                raise TooMuchOutputError
            if time.monotonic() > deadline:
                raise TimeoutError
            time.sleep(0.05)
    finally:
        kill(proc)  # also what it left behind; nothing to do when all of it has ended
        proc.wait()
        for t in threads:
            t.join(1)
        for pipe in (proc.stdin, proc.stdout, proc.stderr):
            with contextlib.suppress(OSError):
                pipe.close()
        _live.discard(proc)
    if stopped():
        raise StoppedError
    if full.is_set():
        raise TooMuchOutputError
    return proc.returncode, out.decode("utf-8", "replace"), err.decode("utf-8", "replace")
