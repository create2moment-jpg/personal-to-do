"""Keep this process's memory out of core dumps and away from other programs of the same user."""

from __future__ import annotations

import contextlib
import sys

PR_SET_DUMPABLE = 4


def protect_memory() -> None:
    """No core dumps; and on Linux no ``ptrace`` or ``/proc/<pid>/mem`` from another process of the
    same user (an administrator still can). Called before the server receives its first vault
    passphrase; harmless to repeat. Best effort: other systems have no equivalent."""
    with contextlib.suppress(ImportError, OSError, ValueError):
        import resource

        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    if sys.platform == "linux":
        with contextlib.suppress(ImportError, OSError, AttributeError):
            import ctypes

            ctypes.CDLL(None).prctl(PR_SET_DUMPABLE, 0, 0, 0, 0)
