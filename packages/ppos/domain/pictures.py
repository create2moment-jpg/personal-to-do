"""The pictures and files a text shows or keeps: which ones, and how one is packed before it is
encrypted. A file kept with a note is stored like a picture; only its ending is free."""

from __future__ import annotations

import html
import re
from typing import NamedTuple
from urllib.parse import unquote

FOLDERS = {"notes": "note-files", "boards": "boards"}  # in the address -> in the data folder
# A quick look before the exact one: an address has "files" in it, unless it is written with one of
# these (``&#46;``, ``%2E``, a line break inside raw HTML).
OTHER_WRITING = ("&", "%", "<")
SEALED_PICTURE = "sealed_picture"  # in a board item's style: the encrypted name of its picture
# What the audit log says when all pictures of what was locked before are encrypted. There, because
# it travels with the data and older versions of the app do not mind. The name changes when the app
# learns to recognise more: what was locked until then gets its first run again, after a backup.
# (Before: "encrypt_pictures", which missed addresses not written the usual way.)
PICTURES_DONE = "encrypt_pictures_any_spelling"
_NAME = r"[0-9a-f]{64}\.[a-z0-9]{1,10}"
FILE_NAME = re.compile(_NAME)  # <sha-256 of the content>.<ending>; use fullmatch
NAMES = FILE_NAME  # to find the names in any text, address or not
# A name as somebody may have typed it and the address still works: `\.` for the dot, capitals.
# Looked for from the dot, which is several times faster: every text of the app goes through this.
_DOT = re.compile(r"\.([a-zA-Z0-9]{1,10})")
_STEM = re.compile("[0-9a-fA-F]{64}")
_ADDRESS = re.compile(rf"/api/(notes|boards)/files/({_NAME})(?![0-9a-z])")
# A stored name as the last part of an address, and what stands before it when written plainly
_SEGMENT = re.compile(r"(?<=[/\\])[0-9a-fA-F]{64}\.[a-zA-Z0-9]{1,10}(?![0-9a-zA-Z])")
_BEFORE = re.compile(r"api[/\\](notes|boards)[/\\]files[/\\]\Z", re.IGNORECASE)
_BACKSLASHES = re.compile(r"(?<!\\)\\+")
_LINE_BREAKS = re.compile(r"[\t\r\n]+")
_HEX_IN_PERCENT = re.compile(r"%(?:3[0-9]|[46][1-6])")  # a hex digit written with a percent sign
_HEX_DIGITS = frozenset("0123456789abcdefABCDEF")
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


def _slashes(found: re.Match[str]) -> str:
    """Before a sign, Markdown's escape, which is not part of the address; before a letter or a
    digit, what a browser reads as ``/``."""
    after = found.string[found.end() : found.end() + 1]
    return "/" if after.isascii() and after.isalnum() else ""


def _decoded(text: str) -> str:
    """``text`` with an address in it as a browser and the server read it: HTML entities, then
    backslashes, then percent signs. Each once, and in time that grows with the length."""
    if "&" in text:
        text = html.unescape(text)
    if "\\" in text:
        text = _BACKSLASHES.sub(_slashes, text)
    if "%" in text:
        text = unquote(text)
    return text


def _long_hex(text: str) -> bool:
    """64 hex digits in a row. Such a run covers one of every 64th places, so only those are
    looked at: far quicker than a search of the whole text."""
    for i in range(63, len(text), 64):
        if text[i] in _HEX_DIGITS and _STEM.search(text, i - 63, i + 64):
            return True
    return False


def may_hold_name(text: str) -> bool:
    """A quick look before any decoding: a stored name, however written, needs 64 hex digits in a
    row, or some of them written as ``&#…;`` or ``%61``, or broken up inside raw HTML. Ordinary
    prose with ``&``, ``%``, ``<`` and backslashes has none of these."""
    if _long_hex(text) or "&#" in text or "&percnt;" in text:
        return True
    if "%" in text and _HEX_IN_PERCENT.search(text):
        return True
    if "<" not in text:
        return False
    joined = text
    for written in ("\n", "\r", "\t", "&Tab;", "&NewLine;"):  # much quicker than a pattern
        joined = joined.replace(written, "")
    if len(joined) == len(text):
        return False
    return _long_hex(joined) or ("%" in joined and _HEX_IN_PERCENT.search(joined) is not None)


def _readings(text: str) -> list[str]:
    """``text`` as an address in it is read; plain text is its own only reading."""
    found = [_decoded(text)]
    if "<" in text:
        # raw HTML: a browser drops tabs and line breaks inside an address, and reads a backslash
        # as ``/`` whatever follows it. Markdown around it reads otherwise, so both count.
        found.append(_LINE_BREAKS.sub("", found[0]))
        markup = _LINE_BREAKS.sub("", html.unescape(text)).replace("\\", "/")
        found.append(unquote(markup))
    return list(dict.fromkeys(found))


def pictures_in(text: str) -> set[Picture]:
    """The stored pictures (and kept files) that ``text`` shows or links to, however the address is
    written, wherever it would still open the file. Also used to find what must be encrypted and
    what must stay open, so where the folder is not plain it counts for both."""
    if not may_hold_name(text):
        return set()
    found = {Picture(FOLDERS[where], name) for where, name in _ADDRESS.findall(text)}
    for reading in _readings(text):
        lower = reading.lower()
        if "api" not in lower or "files" not in lower:
            continue
        for m in _SEGMENT.finditer(reading):
            name = m.group(0).lower()
            plain = _BEFORE.search(reading, max(0, m.start() - 24), m.start())
            folders = [FOLDERS[plain[1].lower()]] if plain else list(FOLDERS.values())
            found.update(Picture(folder, name) for folder in folders)
    return found


def note_file_at(destination: str) -> str | None:
    """The stored name, when a link's destination is this app's address of one file kept with a
    note, however it is written (a full address with a host is left alone)."""
    read = _decoded(destination.strip().removeprefix("<").removesuffix(">"))
    if not (read.startswith("api/") or (read.startswith("/") and read[1:2] != "/")):
        return None
    names = {p.name for p in pictures_in(destination) if p.folder == FOLDERS["notes"]}
    return names.pop() if len(names) == 1 else None


def _named(text: str) -> set[str]:
    """Every stored name that stands in ``text``, however it is written."""
    found: set[str] = set()
    for dot in _DOT.finditer(text):
        end = dot.start()
        while text[end - 1 : end] == "\\":  # JSON, as the trash keeps it, writes each one twice
            end -= 1
        if end >= 64 and _STEM.fullmatch(text, end - 64, end):
            found.add(f"{text[end - 64 : end]}.{dot[1]}".lower())
    return found


def names_in(text: str) -> set[str]:
    """Every stored name that stands in ``text``, as an address or bare, however it is written."""
    found = _named(text)
    if may_hold_name(text):
        for reading in _readings(text):
            if reading != text:
                found |= _named(reading)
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
