"""Text helpers shared by importers."""

from __future__ import annotations

import codecs


def decode_text(data: bytes) -> str | None:
    """Plain text in any common encoding: UTF-8 (with or without BOM), UTF-16 with a BOM, else the
    Windows-1252 that "ANSI" .txt files from Windows use. None when it does not look like text."""
    if data.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        try:
            return data.decode("utf-16")
        except UnicodeDecodeError:
            return None
    head = data[:4096]
    if b"\x00" in head:
        return None
    controls = sum(1 for b in head if b < 32 and b not in (9, 10, 12, 13))
    if head and controls / len(head) > 0.02:
        return None  # binary data that happens to hold no NUL bytes
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        pass
    try:
        return data.decode("cp1252")
    except UnicodeDecodeError:  # five bytes are undefined in cp1252; Latin-1 maps every byte
        return data.decode("latin-1")
