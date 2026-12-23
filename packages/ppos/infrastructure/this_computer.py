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


def _id_file() -> Path:
    system = platform.system()
    if system == "Windows":
        base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    elif system == "Darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state")
    return base / "personal-os" / "computer-id"


def _stored() -> str:
    path = _id_file()
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        text = path.read_text(encoding="ascii").strip()
        if not re.fullmatch(r"[0-9a-f]{32}", text):
            raise ValueError("the id of this computer is damaged") from None
        return text
    text = secrets.token_hex(16)
    with os.fdopen(fd, "w", encoding="ascii") as fh:
        fh.write(text)
    return text


def computer_tag(set_id: bytes) -> str | None:
    """Eight characters for the names of this set-up's copies made here. They say nothing about
    the computer. None: it has no id that can be relied on."""
    try:
        stored = _stored()
    except (OSError, ValueError, RuntimeError):
        log.warning("this computer has no id to tell its copies apart", exc_info=True)
        return None
    try:
        system = SYSTEM_ID.read_bytes().strip()
    except OSError:
        system = b""
    return hashlib.sha256(b"\0".join((stored.encode(), system, set_id))).hexdigest()[:8]
