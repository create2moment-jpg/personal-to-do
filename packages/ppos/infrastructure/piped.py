"""A local tool that gets its input on standard input, so nothing is written for it."""

from __future__ import annotations

import subprocess
import time
from collections.abc import Callable, Mapping


class StoppedError(Exception):
    """``stop`` said so while the tool was running; it has been killed."""


def run_piped(
    args: list[str],
    data: bytes,
    *,
    timeout: float,
    stop: Callable[[], bool] = lambda: False,
    env: Mapping[str, str] | None = None,
) -> tuple[int, str, str]:
    """(exit code, stdout, stderr). Raises OSError, TimeoutError or StoppedError. No shell."""
    deadline = time.monotonic() + timeout
    proc = subprocess.Popen(  # noqa: S603 - fixed argument list
        args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env
    )
    first: bytes | None = data
    with proc:
        try:
            while True:
                if stop():
                    raise StoppedError
                if time.monotonic() > deadline:
                    raise TimeoutError
                try:
                    out, err = proc.communicate(first, timeout=0.2)
                    break
                except subprocess.TimeoutExpired:
                    first = None  # the rest of the input is still being handed over
        finally:
            proc.kill()  # nothing to do when it has ended
    return proc.returncode, out.decode("utf-8", "replace"), err.decode("utf-8", "replace")
