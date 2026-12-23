"""Names for exported files that unpack everywhere: Linux counts bytes (255 to a name), Windows
keeps some names for itself and cuts long paths, and direction or control signs can make a name
read as something else."""

from __future__ import annotations

import re
import unicodedata

# room is left under 255 bytes for an ending and " (2)"
MAX_NAME_BYTES = 200
MAX_NAME_CHARS = 120
# the path inside the zip: Windows stops at 260 with the folder it is unpacked into
MAX_PATH_UNITS = 180
_UNSAFE = re.compile(r'[\\/:*?"<>|#^\[\]]')
_BIDI = frozenset("\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069")
_RESERVED = frozenset(
    ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"]
    + [f"{port}{n}" for port in ("COM", "LPT") for n in "0123456789¹²³"]
)


def _units(text: str) -> int:
    return len(text.encode("utf-16-le", "replace")) // 2


def _cut(name: str, chars: int, size: int = MAX_NAME_BYTES) -> str:
    name = name[:chars]
    while len(name.encode("utf-8", "replace")) > size:
        name = name[:-1]
    return name.strip(" .")


def file_name(title: str) -> str:
    """A title as a portable file name, without an ending."""
    kept = "".join(
        " " if unicodedata.category(c) in ("Cc", "Zl", "Zp") else c
        for c in title
        if c not in _BIDI and c != "\ufeff" and unicodedata.category(c) != "Cs"
    )
    name = _cut(" ".join(_UNSAFE.sub(" ", kept).split()).strip(" ."), MAX_NAME_CHARS)
    if name.split(".")[0].strip().upper() in _RESERVED:
        name = f"_{name}"
    return name or "Untitled"


def fit_path(path: str, taken: int = 0) -> str:
    """A path of such names (no ending) shortened until it unpacks on Windows. ``taken``: what
    stands before it in the zip."""
    room = MAX_PATH_UNITS - taken
    parts = path.split("/")
    for most in (60, 30, 16, 8):
        if _units("/".join(parts)) <= room:
            return "/".join(parts)
        parts = [
            _cut(p, max(most, 40) if i == len(parts) - 1 else most) or "_"
            for i, p in enumerate(parts)
        ]
    if _units("/".join(parts)) > room and len(parts) > 4:
        parts = [*parts[:2], "_", *parts[-2:]]
    return "/".join(parts)
