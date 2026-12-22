"""Finding the notes that may name a title, through the full-text index and without missing one.

The exact rule for "this text names that title" is a regular expression in the domain layer; running
it over every note is slow with thousands of notes. The full-text index narrows it down to a few
candidates: the same words in the same order. For nearly every text it can only find too many, never
too few, and the domain rule then decides.

The exceptions are characters the index and Python read differently: SQLite's tokenizer knows
Unicode 6.1, so a newer emoji typed right behind a word is glued to that word, and a few letters
(the Turkish dotless i, Greek and Cyrillic letters with old variants) fold their case differently.
``UNUSUAL`` covers them generously. Notes that contain one are always candidates, and migration
0041 keeps a small partial index of exactly those notes, so finding them costs nothing.
``tests/integration/test_mentions.py`` checks the ranges against the running SQLite and Python.
"""

from __future__ import annotations

import re

# Inclusive code point ranges. Generous on purpose: a range too many costs a little time, a missing
# one would hide a mention. Must stay equal to migration 0041 (a test compares them).
UNUSUAL: tuple[tuple[int, int], ...] = (
    (0x130, 0x131), (0x250, 0x2AF), (0x345, 0x1FFF), (0x2065, 0x209F), (0x20BA, 0x20FF),
    (0x218A, 0x218F), (0x23F4, 0x245F), (0x2700, 0x2700), (0x2B4D, 0x2FFF), (0x3040, 0x3040),
    (0x3097, 0x3098), (0x3100, 0x33FF), (0x4DB6, 0x4DBF), (0x9FCD, 0x9FFF), (0xA48D, 0xABFF),
    (0xD7A4, 0xFE0E), (0xFE10, 0xFF00), (0xFFBF, 0x1F2FF), (0x1F321, 0x1F336), (0x1F37D, 0x1F37F),
    (0x1F394, 0x1F3FF), (0x1F43F, 0x1F43F), (0x1F441, 0x1F441), (0x1F4F8, 0x1F4FF),
    (0x1F53E, 0x1F5FA), (0x1F641, 0x1F644), (0x1F650, 0x1F67F), (0x1F6C6, 0x10FFFF),
)  # fmt: skip

_UNUSUAL = re.compile("[" + "".join(f"{chr(a)}-{chr(b)}" for a, b in UNUSUAL) + "]")

# The same condition in SQL, written exactly as in the migration: SQLite only uses a partial index
# when the query repeats its condition.
HAS_UNUSUAL_SQL = (
    "body GLOB '*[' || char("
    + ", ".join(f"0x{a:X}, 0x2D, 0x{b:X}" for a, b in UNUSUAL)
    + ") || ']*'"
)


def phrase_query(title: str) -> str | None:
    """The full-text query whose hits (plus the notes with unusual characters) hold every note
    that names ``title``; None when the index cannot answer and every note has to be read."""
    if any(_UNUSUAL.match(c) and c.lower() != c.upper() for c in title):
        return None  # a letter whose other case may look usual in a note
    if not any(c.isalnum() and not _UNUSUAL.match(c) for c in title):
        return None  # only signs: the index holds words
    return 'body : "' + title.replace('"', '""') + '"'
