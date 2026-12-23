"""An id for this computer (and this user on it), to tell its copies from those of another one.

A data folder can be copied to a second computer by hand, with everything in it. So the id lies
outside the data folder and in no backup: in the user's own folder for program state. On Linux it
is mixed with the id of the installed system, for when the whole home folder is copied.
"""

from __future__ import annotations

import hashlib
import logging
import os
import platform
import re
import secrets
from pathlib import Path

log = logging.getLogger("ppos.backup")
SYSTEM_ID = Path("/etc/machine-id")


def id_file() -> Path:
    """Where the id lies. Without this file a new one is made."""
    system = platform.system()
    if system == "Windows":
        base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    elif system == "Darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state")
    return base / "personal-os" / "computer-id"


class NoIdError(Exception):
    """A sentence for the owner: why this computer has no id that can be relied on."""


def _read(path: Path) -> str | None:
    try:
        text = path.read_text(encoding="utf-8", errors="replace").strip()
    except FileNotFoundError:
        return None
    if not re.fullmatch(r"[0-9a-f]{32}", text):
        raise NoIdError(
            f"The id of this computer was lost or is damaged. Delete the file {path}, and the next "
            "copy makes a new one."
        )
    return text


def _stored() -> str:
    path = id_file()
    if text := _read(path):
        return text
    path.parent.mkdir(parents=True, exist_ok=True)
    fresh = path.with_name(f"{path.name}.{secrets.token_hex(4)}.tmp")
    try:
        with os.fdopen(os.open(fresh, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as fh:
            fh.write(secrets.token_hex(16))
            fh.flush()
            os.fsync(fh.fileno())
        try:
            os.link(fresh, path)  # when two start at once, the first one's id stays
        except FileExistsError:
            pass
        except OSError:  # no hard links here
            fresh.replace(path)
    finally:
        fresh.unlink(missing_ok=True)
    if text := _read(path):
        return text
    raise OSError("the id of this computer is gone again")


def why_no_id() -> str:
    try:
        _stored()
    except NoIdError as exc:
        return str(exc)
    except (OSError, RuntimeError):
        pass
    return "This computer has no id: its folder for program state cannot be read or written."


def computer_tag(set_id: bytes) -> str | None:
    """Eight characters for the names of this set-up's copies made here. They say nothing about
    the computer. None: it has no id that can be relied on."""
    try:
        stored = _stored()
    except (OSError, NoIdError, RuntimeError):
        log.warning("this computer has no id to tell its copies apart", exc_info=True)
        return None
    try:
        system = SYSTEM_ID.read_bytes().strip()
    except OSError:
        system = b""
    return hashlib.sha256(b"\0".join((stored.encode(), system, set_id))).hexdigest()[:8]
