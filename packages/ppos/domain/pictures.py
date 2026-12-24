"""The pictures and files a text shows or keeps: which ones, and how one is packed before it is
encrypted. A file kept with a note is stored like a picture; only its ending is free."""

from __future__ import annotations

import re
from typing import NamedTuple

FOLDERS = {"notes": "note-files", "boards": "boards"}  # in the address -> in the data folder
IN_TEXT = "/files/"  # every address has it: a quick look before the exact one
SEALED_PICTURE = "sealed_picture"  # in a board item's style: the encrypted name of its picture
# What the audit log says when all pictures of what was locked before are encrypted. There, because
# it travels with the data and older versions of the app do not mind.
PICTURES_DONE = "encrypt_pictures"
_NAME = r"[0-9a-f]{64}\.[a-z0-9]{1,10}"
FILE_NAME = re.compile(_NAME)  # <sha-256 of the content>.<ending>; use fullmatch
NAMES = FILE_NAME  # to find the names in any text, address or not
# A name as somebody may have typed it and the address still works: `\.` for the dot, capitals.
# Looked for from the dot, which is several times faster: every text of the app goes through this.
_DOT = re.compile(r"\.([a-zA-Z0-9]{1,10})")
_STEM = re.compile("[0-9a-fA-F]{64}")
_ADDRESS = re.compile(rf"/api/(notes|boards)/files/({_NAME})(?![0-9a-z])")
MAX_FILE_BYTES = 50 * 1024 * 1024  # a file kept with a note
MIME_PICTURE_ENDINGS = ("png", "jpg", "gif", "webp")
# endings the data folder uses itself: unfinished writes and encrypted files
_OWN_ENDINGS = ("part", "enc", "tmp")
_BLOCK = 64 * 1024


class Picture(NamedTuple):
    folder: str  # note-files or boards
    name: str  # <sha-256 of the content>.<type>

    @property
    def path(self) -> str:
        return f"{self.folder}/{self.name[:2]}/{self.name}"


class Seen(NamedTuple):
    """When a look first found a file unused (B-093)."""

    since: float  # by the computer's clock
    run: str  # which run of the app looked
    mono: float  # that run's own count of seconds, which no setting of the clock moves


def pictures_in(text: str) -> set[Picture]:
    if IN_TEXT not in text:
        return set()
    return {Picture(FOLDERS[where], name) for where, name in _ADDRESS.findall(text)}


def names_in(text: str) -> set[str]:
    """Every stored name that stands in ``text``, however it is written."""
    found: set[str] = set()
    for dot in _DOT.finditer(text):
        end = dot.start()
        while text[end - 1 : end] == "\\":  # JSON, as the trash keeps it, writes each one twice
            end -= 1
        if end >= 64 and _STEM.fullmatch(text, end - 64, end):
            found.add(f"{text[end - 64 : end]}.{dot[1]}".lower())
    return found


def is_stored_name(name: str) -> bool:
    """A name the app itself gives a file in the data folder."""
    return bool(FILE_NAME.fullmatch(name)) and name.rpartition(".")[2] not in _OWN_ENDINGS


def file_ext(filename: str) -> str:
    """The ending a kept file is stored under: its own, when it is a plain one."""
    ext = filename.rpartition(".")[2].lower() if "." in filename else ""
    plain = re.fullmatch(r"[a-z0-9]{1,10}", ext) and ext not in _OWN_ENDINGS
    return f".{ext}" if plain else ".bin"


# signs that turn the reading direction, and control signs
_HIDDEN_SIGNS = re.compile(
    "[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]"
)


def shown_name(name: str) -> str:
    """A file's name as it is shown and saved: `…\\u202Efdp.exe` must not read as a PDF."""
    return _HIDDEN_SIGNS.sub("", name)


def on_board(name: str) -> Picture:
    return Picture(FOLDERS["boards"], name)


def pack(name: str, data: bytes) -> bytes:
    """With its name, and filled up so that the length does not tell which picture it is."""
    head = name.encode()
    whole = bytes([len(head)]) + head + len(data).to_bytes(8, "big") + data
    return whole + bytes(-len(whole) % _BLOCK)


def unpack(whole: bytes) -> tuple[str, bytes]:
    n = whole[0] + 1
    size = int.from_bytes(whole[n : n + 8], "big")
    data = whole[n + 8 : n + 8 + size]
    if len(data) != size:
        raise ValueError("the picture is not complete")
    return whole[1:n].decode(), data
